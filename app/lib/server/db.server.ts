import type { AppLoadContext } from "react-router";

export type AppEnv = Env & {
  SETUP_TOKEN?: string;
  /** Turnstile anti-spam: active only when both keys are set. */
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  /** Tadjer central licensing API. Empty = unmanaged (never locks). */
  PLATFORM_API_URL?: string;
  PLATFORM_LICENSE_KEY?: string;
  PLATFORM_WEBHOOK_SECRET?: string;
  /** PBKDF2 iterations for new password hashes (default 20000; raise on Workers Paid). */
  PASSWORD_ITERATIONS?: string;
};

export function envOf(context: AppLoadContext): AppEnv {
  return context.cloudflare.env as AppEnv;
}

export function waitUntil(context: AppLoadContext, p: Promise<unknown>) {
  context.cloudflare.ctx.waitUntil(p.catch((e) => console.error("waitUntil task failed", e)));
}

export const uid = () => crypto.randomUUID();
export const now = () => Date.now();

type Param = string | number | null;

export async function all<T>(db: D1Database, sql: string, ...params: Param[]): Promise<T[]> {
  const r = await db.prepare(sql).bind(...params).all<T>();
  return r.results ?? [];
}

export async function first<T>(db: D1Database, sql: string, ...params: Param[]): Promise<T | null> {
  return (await db.prepare(sql).bind(...params).first<T>()) ?? null;
}

export async function run(db: D1Database, sql: string, ...params: Param[]) {
  return db.prepare(sql).bind(...params).run();
}

export const bool = (v: unknown) => v === 1 || v === true || v === "1";
export const int = (b: boolean) => (b ? 1 : 0);

/** Build "?, ?, ?" for IN clauses. */
export const placeholders = (n: number) => Array.from({ length: n }, () => "?").join(", ");

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export function notFound(): never {
  throw new Response("Not found", { status: 404 });
}
