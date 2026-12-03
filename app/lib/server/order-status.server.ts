import { isStage, MAX_STATUSES, resolveStatuses, STATUS_TONES, type StatusDef } from "../order-status";
import { now, first, type AppEnv } from "./db.server";

const KEY = "order_statuses";

/** The effective status list (built-ins always present). */
export async function getOrderStatuses(env: AppEnv): Promise<StatusDef[]> {
  const row = await first<{ value: string }>(env.DB, "SELECT value FROM settings WHERE key = ?", KEY);
  let stored: unknown = null;
  try {
    stored = row ? JSON.parse(row.value) : null;
  } catch {
    stored = null;
  }
  return resolveStatuses(stored);
}

export class StatusListError extends Error {
  constructor(public code: string) {
    super(code);
  }
}

/**
 * Validate and store the list. Keys are immutable (an unknown key that is not a custom one already
 * stored is accepted only as a new custom status with that key), built-ins cannot be removed, and a
 * custom status needs a label in at least one locale. Deleting a custom status that orders use
 * moves those orders to their stage's default status (key === stage) in the same batch.
 */
export async function saveOrderStatuses(env: AppEnv, input: unknown): Promise<StatusDef[]> {
  if (!Array.isArray(input)) throw new StatusListError("invalid");
  if (input.length > MAX_STATUSES) throw new StatusListError("too_many_statuses");
  const current = await getOrderStatuses(env);
  const currentByKey = new Map(current.map((s) => [s.key, s]));
  const seen = new Set<string>();
  const next: StatusDef[] = [];
  for (const raw of input as Partial<StatusDef>[]) {
    if (!raw || typeof raw.key !== "string" || !/^[a-z0-9_]{1,40}$/.test(raw.key) || seen.has(raw.key)) throw new StatusListError("invalid");
    seen.add(raw.key);
    const existing = currentByKey.get(raw.key);
    const stage = existing ? existing.stage : raw.stage; // a status never changes stage once created
    if (!isStage(stage)) throw new StatusListError("invalid");
    const label: Record<string, string> = {};
    if (raw.label && typeof raw.label === "object")
      for (const [l, v] of Object.entries(raw.label)) if (typeof v === "string" && v.trim()) label[l] = v.trim().slice(0, 60);
    const builtin = existing?.builtin ?? false;
    if (!builtin && !Object.keys(label).length) throw new StatusListError("status_label_required");
    next.push({
      key: raw.key,
      stage,
      label,
      tone: (STATUS_TONES as readonly string[]).includes(raw.tone as string) ? raw.tone! : (existing?.tone ?? "gray"),
      builtin,
      hidden: raw.hidden === true && raw.key !== stage,
    });
  }
  for (const s of current) if (s.builtin && !seen.has(s.key)) throw new StatusListError("status_builtin");
  const removed = current.filter((s) => !s.builtin && !seen.has(s.key));
  const resolved = resolveStatuses(next);

  const t = now();
  const db = env.DB;
  await db.batch([
    ...removed.map((s) =>
      db.prepare("UPDATE orders SET status_key = ? WHERE status_key = ?").bind(s.stage, s.key),
    ),
    db
      .prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .bind(KEY, JSON.stringify(resolved), t),
  ]);
  return resolved;
}
