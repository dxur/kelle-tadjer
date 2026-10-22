import { isbot } from "isbot";
import { envOf, waitUntil } from "~/lib/server/db.server";
import { isStoreLocked } from "~/lib/server/platform.server";
import { getSettings } from "~/lib/server/settings.server";
import { deviceOf, isSource } from "~/lib/traffic";
import { dayKey } from "~/lib/utils";
import type { Route } from "./+types/track";

const SCOPE = /^(store|page:[\w-]{8,40}|product:[\w-]{8,40})$/;
const TYPES = new Set(["view", "add_to_cart", "checkout"]);

type Event = { scope: string; type: string; first: boolean };

/**
 * First-party analytics beacon (see lib/client.ts → trackEvents).
 * Writes one small counter row per metric into daily_stats. Real browsers only (bots skipped).
 */
export async function action({ request, context }: Route.ActionArgs) {
  const ua = request.headers.get("user-agent") ?? "";
  if (isbot(ua)) return new Response(null, { status: 204 });
  let body: { events?: unknown; source?: unknown; scopes?: unknown };
  try {
    body = await request.json();
  } catch {
    return new Response(null, { status: 400 });
  }
  // Older pages (cached before an update) send { scopes } — count them as plain views.
  const raw: unknown[] = Array.isArray(body.events)
    ? body.events
    : Array.isArray(body.scopes)
      ? body.scopes.map((scope) => ({ scope, type: "view", first: false }))
      : [];
  const events = raw
    .filter((e): e is Event => {
      const x = e as Event;
      return !!x && typeof x.scope === "string" && SCOPE.test(x.scope) && TYPES.has(x.type);
    })
    .slice(0, 5);
  if (!events.length) return new Response(null, { status: 204 });

  const env = envOf(context);
  if (await isStoreLocked(env)) return new Response(null, { status: 204 });
  const source = isSource(body.source) ? body.source : "direct";
  const device = deviceOf(ua);

  waitUntil(
    context,
    (async () => {
      const { timezone } = await getSettings(env);
      const day = dayKey(Date.now(), timezone);
      const inc = (scope: string, metric: string, dim = "") =>
        env.DB.prepare(
          `INSERT INTO daily_stats (scope, day, metric, dim, value) VALUES (?, ?, ?, ?, 1)
           ON CONFLICT(scope, day, metric, dim) DO UPDATE SET value = value + 1`,
        ).bind(scope, day, metric, dim);
      const statements: D1PreparedStatement[] = [];
      for (const e of events) {
        if (e.type === "view") {
          statements.push(inc(e.scope, "views"));
          if (e.first === true) {
            statements.push(inc(e.scope, "visitors"));
            // source/device breakdowns for the store and landing pages (not per product: fewer writes)
            if (!e.scope.startsWith("product:")) statements.push(inc(e.scope, "source", source), inc(e.scope, "device", device));
          }
        } else if (e.first === true) {
          statements.push(inc(e.scope, e.type));
        }
      }
      if (statements.length) await env.DB.batch(statements);
    })(),
  );
  return new Response(null, { status: 204 });
}

export function loader() {
  return new Response(null, { status: 405 });
}
