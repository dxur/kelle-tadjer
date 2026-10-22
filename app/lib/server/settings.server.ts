import { mergeSettings, type StoreSettings } from "../settings";
import { bump, cached } from "./cache.server";
import { first, now, run, type AppEnv } from "./db.server";

async function loadSettings(env: AppEnv): Promise<StoreSettings> {
  const row = await first<{ value: string }>(env.DB, "SELECT value FROM settings WHERE key = 'store'");
  return mergeSettings(row ? JSON.parse(row.value) : {});
}

/** Full settings, including secrets. Server-side only. */
export function getSettings(env: AppEnv, opts: { fresh?: boolean } = {}) {
  if (opts.fresh) return loadSettings(env);
  return cached(env, "settings", "store", () => loadSettings(env));
}

export async function saveSettings(env: AppEnv, settings: StoreSettings) {
  await run(
    env.DB,
    `INSERT INTO settings (key, value, updated_at) VALUES ('store', ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    JSON.stringify(settings),
    now(),
  );
  await bump(env, "settings");
}
