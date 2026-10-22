/**
 * Tadjer platform licensing.
 *
 * Each deployed store holds a license issued by the central Tadjer API. The store:
 *   • checks the API in the background (cron every 6h, and when the cached state is stale),
 *   • accepts signed webhooks from the API (to push updates immediately),
 *   • lets an admin trigger a check from /admin/billing.
 *
 * Expiry is evaluated locally from `expiresAt`, so a store still locks on time even if the API
 * is unreachable, and an API outage never locks an active store early.
 * With no PLATFORM_API_URL configured the store is "unmanaged" and never locks (local dev).
 * The API contract is documented in docs/src/platform-api.md.
 */
import type { AppEnv } from "./db.server";

export type PlatformStatus = "active" | "trial" | "expired" | "suspended" | "pending" | "unmanaged";

export type PlatformPayment = {
  instructions?: string;
  amount?: string;
  url?: string;
  whatsapp?: string;
  email?: string;
  phone?: string;
};

export type PlatformState = {
  status: PlatformStatus;
  plan: string | null;
  expiresAt: number | null; // epoch ms
  graceDays: number;
  message: string | null;
  payment: PlatformPayment;
  checkedAt: number | null;
  source: "api" | "webhook" | "default";
  lastError: string | null;
};

const DAY = 86_400_000;
const KV_KEY = "platform:state";
const STALE_AFTER = 12 * 60 * 60 * 1000;
const VERSION = "1.0.0";

const DEFAULT_STATE: PlatformState = {
  status: "pending",
  plan: null,
  expiresAt: null,
  graceDays: 0,
  message: null,
  payment: {},
  checkedAt: null,
  source: "default",
  lastError: null,
};

export function isManaged(env: AppEnv) {
  return Boolean(env.PLATFORM_API_URL);
}

let memo: { state: PlatformState; exp: number } | null = null;

export async function getPlatformState(env: AppEnv): Promise<PlatformState> {
  if (!isManaged(env)) return { ...DEFAULT_STATE, status: "unmanaged" };
  if (memo && memo.exp > Date.now()) return memo.state;
  let state = (await env.CACHE.get<PlatformState>(KV_KEY, { type: "json", cacheTtl: 60 })) ?? null;
  if (!state) {
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'platform'").first<{ value: string }>();
    state = row ? { ...DEFAULT_STATE, ...(JSON.parse(row.value) as Partial<PlatformState>) } : DEFAULT_STATE;
    if (row) await env.CACHE.put(KV_KEY, JSON.stringify(state));
  }
  memo = { state, exp: Date.now() + 15_000 };
  return state;
}

async function saveState(env: AppEnv, state: PlatformState) {
  memo = { state, exp: Date.now() + 15_000 };
  await Promise.all([
    env.DB.prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES ('platform', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
      .bind(JSON.stringify(state), Date.now())
      .run(),
    env.CACHE.put(KV_KEY, JSON.stringify(state)),
  ]);
}

/** Whether the storefront should be taken offline. */
export function isLocked(s: PlatformState, now = Date.now()) {
  if (s.status === "unmanaged" || s.status === "pending") return false;
  if (s.status === "suspended" || s.status === "expired") return true;
  if (s.expiresAt != null && now > s.expiresAt + s.graceDays * DAY) return true;
  return false;
}

export function daysLeft(s: PlatformState, now = Date.now()) {
  if (s.expiresAt == null) return null;
  return Math.ceil((s.expiresAt - now) / DAY);
}

export function needsRefresh(s: PlatformState) {
  return s.status !== "unmanaged" && (!s.checkedAt || Date.now() - s.checkedAt > STALE_AFTER);
}

/** Normalise a license object coming from the API or a webhook. */
function fromLicense(raw: unknown, source: PlatformState["source"], prev: PlatformState): PlatformState {
  const l = (raw ?? {}) as Record<string, unknown>;
  const status = ["active", "trial", "expired", "suspended"].includes(String(l.status)) ? (l.status as PlatformStatus) : prev.status;
  const expires = l.expiresAt ?? l.expires_at;
  const expiresAt = typeof expires === "number" ? expires : typeof expires === "string" && !Number.isNaN(Date.parse(expires)) ? Date.parse(expires) : expires === null ? null : prev.expiresAt;
  const p = (l.payment ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 2000) : undefined);
  return {
    status,
    plan: str(l.plan) ?? prev.plan,
    expiresAt,
    graceDays: Math.max(0, Math.min(30, Number(l.graceDays ?? l.grace_days ?? prev.graceDays) || 0)),
    message: str(l.message) ?? null,
    payment: {
      instructions: str(p.instructions),
      amount: str(p.amount),
      url: str(p.url),
      whatsapp: str(p.whatsapp),
      email: str(p.email),
      phone: str(p.phone),
    },
    checkedAt: Date.now(),
    source,
    lastError: null,
  };
}

/** Ask the central API for the current license. Keeps the last known state on failure. */
export async function checkPlatform(env: AppEnv, host?: string): Promise<PlatformState> {
  const prev = await getPlatformState(env);
  if (!isManaged(env)) return prev;
  try {
    const res = await fetch(`${env.PLATFORM_API_URL!.replace(/\/$/, "")}/v1/license/check`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${env.PLATFORM_LICENSE_KEY ?? ""}`,
      },
      body: JSON.stringify({ host: host ?? null, version: VERSION }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json()) as { license?: unknown };
    const next = fromLicense(body.license ?? body, "api", prev);
    await saveState(env, next);
    return next;
  } catch (e) {
    const next = { ...prev, checkedAt: Date.now(), lastError: e instanceof Error ? e.message : String(e) };
    await saveState(env, next);
    return next;
  }
}

// ───────── webhooks ─────────

async function hmacHex(secret: string, message: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/**
 * Handle a webhook from the central API.
 * Headers: x-tadjer-timestamp (unix seconds), x-tadjer-signature = hex(HMAC-SHA256(secret, `${timestamp}.${rawBody}`)).
 * Body: { "event": "license.updated", "license": {…} }  or  { "event": "license.refresh" }.
 */
export async function handlePlatformWebhook(env: AppEnv, request: Request): Promise<Response> {
  if (!isManaged(env) || !env.PLATFORM_WEBHOOK_SECRET) return Response.json({ error: "not_configured" }, { status: 404 });
  const raw = await request.text();
  const ts = request.headers.get("x-tadjer-timestamp") ?? "";
  const sig = (request.headers.get("x-tadjer-signature") ?? "").toLowerCase().replace(/^sha256=/, "");
  if (!ts || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return Response.json({ error: "stale" }, { status: 401 });
  if (!safeEqual(sig, await hmacHex(env.PLATFORM_WEBHOOK_SECRET, `${ts}.${raw}`))) return Response.json({ error: "bad_signature" }, { status: 401 });

  let body: { event?: string; license?: unknown };
  try {
    body = JSON.parse(raw);
  } catch {
    return Response.json({ error: "bad_json" }, { status: 400 });
  }
  const prev = await getPlatformState(env);
  if (body.event === "license.updated" && body.license) {
    const next = fromLicense(body.license, "webhook", prev);
    await saveState(env, next);
    return Response.json({ ok: true, status: next.status, locked: isLocked(next) });
  }
  const next = await checkPlatform(env, new URL(request.url).host);
  return Response.json({ ok: true, status: next.status, locked: isLocked(next) });
}

/** True when public pages (store, landing pages, checkout) must be offline. */
export async function isStoreLocked(env: AppEnv) {
  return isManaged(env) && isLocked(await getPlatformState(env));
}
