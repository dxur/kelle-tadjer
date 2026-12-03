import { redirect } from "react-router";
import type { Locale } from "../i18n";
import { first, now, run, uid, type AppEnv } from "./db.server";
import { can, resolvePermissions, type Permission } from "../permissions";
import { getPlatformState, isLocked } from "./platform.server";

export type AdminRole = "owner" | "staff";
export type AdminUser = {
  id: string;
  email: string;
  name: string;
  role: AdminRole;
  locale: Locale;
  job: string | null;
  permissions: Permission[];
};
type AdminRow = Omit<AdminUser, "permissions"> & { permissions: string | null };

export const toAdminUser = (r: AdminRow): AdminUser => ({ ...r, permissions: resolvePermissions(r.role, r.permissions) });

const COOKIE = "kelle_session";
const SESSION_DAYS = 30;
/**
 * PBKDF2-SHA256 cost. 100k (the WebCrypto maximum on Workers) takes ~15 ms of CPU, which alone
 * exceeds the 10 ms free-plan budget, so the default is 20k (~3 ms). Login is rate-limited per IP
 * and per account. On Workers Paid, set PASSWORD_ITERATIONS=100000: hashes upgrade at next login.
 */
const DEFAULT_ITERATIONS = 20_000;
export function passwordIterations(env: AppEnv) {
  return iterations(env);
}
function iterations(env: AppEnv) {
  const n = Number(env.PASSWORD_ITERATIONS);
  return Number.isInteger(n) && n >= 10_000 && n <= 100_000 ? n : DEFAULT_ITERATIONS;
}

// ───────── helpers ─────────
const enc = new TextEncoder();

function b64(bytes: ArrayBuffer | Uint8Array) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = "";
  for (const b of arr) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function unb64(s: string) {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function sha256(input: string) {
  return b64(await crypto.subtle.digest("SHA-256", enc.encode(input)));
}

function timingSafeEqual(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function pbkdf2(password: string, salt: Uint8Array, iterations: number) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations }, key, 256);
  return new Uint8Array(bits);
}

export async function hashPassword(password: string, iter = DEFAULT_ITERATIONS) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await pbkdf2(password, salt, iter);
  return `pbkdf2$${iter}$${b64(salt)}$${b64(hash)}`;
}

const hashIterations = (stored: string) => Number(stored.split("$")[1]);

export async function verifyPassword(password: string, stored: string) {
  const [scheme, iter, salt, hash] = stored.split("$");
  if (scheme !== "pbkdf2") return false;
  const computed = await pbkdf2(password, unb64(salt), Number(iter));
  return timingSafeEqual(computed, unb64(hash));
}

function readCookie(request: Request, name: string) {
  const header = request.headers.get("cookie") ?? "";
  for (const part of header.split(/;\s*/)) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i) === name) return decodeURIComponent(part.slice(i + 1));
  }
  return null;
}

function cookie(env: AppEnv, value: string, maxAge: number) {
  const secure = env.SECURE_COOKIES === "1" ? "; Secure" : "";
  return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

export function clientIp(request: Request) {
  return request.headers.get("cf-connecting-ip") ?? request.headers.get("x-forwarded-for")?.split(",")[0] ?? "";
}

// ───────── sessions ─────────
export async function createSession(env: AppEnv, adminId: string, request: Request) {
  const token = b64(crypto.getRandomValues(new Uint8Array(32)));
  const t = now();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO sessions (id, admin_id, expires_at, created_at, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?)",
    ).bind(
      await sha256(token),
      adminId,
      t + SESSION_DAYS * 86_400_000,
      t,
      clientIp(request),
      (request.headers.get("user-agent") ?? "").slice(0, 300),
    ),
    env.DB.prepare("UPDATE admins SET last_login_at = ? WHERE id = ?").bind(t, adminId),
    env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(t),
  ]);
  return cookie(env, token, SESSION_DAYS * 86_400);
}

export async function destroySession(env: AppEnv, request: Request) {
  const token = readCookie(request, COOKIE);
  if (token) await run(env.DB, "DELETE FROM sessions WHERE id = ?", await sha256(token));
  return cookie(env, "", 0);
}

export async function getAdmin(env: AppEnv, request: Request): Promise<AdminUser | null> {
  const token = readCookie(request, COOKIE);
  if (!token) return null;
  const row = await first<AdminRow>(
    env.DB,
    `SELECT a.id, a.email, a.name, a.role, a.locale, a.job, a.permissions FROM sessions s
     JOIN admins a ON a.id = s.admin_id
     WHERE s.id = ? AND s.expires_at > ? AND a.is_active = 1`,
    await sha256(token),
    now(),
  );
  return row ? toAdminUser(row) : null;
}

/** What a guard asks for: the owner role, one permission, or any one of several. */
export type Need = "owner" | Permission | Permission[];

export function satisfies(admin: AdminUser, need: Need | undefined) {
  if (!need) return true;
  if (need === "owner") return admin.role === "owner";
  return (Array.isArray(need) ? need : [need]).some((p) => can(admin, p));
}

/** Throw 403 unless `admin` has `need` — for checks inside an action, per intent. */
export function assertCan(admin: AdminUser, need: Need) {
  if (!satisfies(admin, need)) throw new Response("Forbidden", { status: 403 });
}

/**
 * Guard for every admin loader/action. Also blocks cross-site form posts
 * by requiring a same-origin Origin header on mutations. `need` is the owner role or the
 * permission(s) the screen requires (any one of a list is enough).
 */
export async function requireAdmin(
  env: AppEnv,
  request: Request,
  need?: Need,
  opts: { allowLocked?: boolean } = {},
): Promise<AdminUser> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    const origin = request.headers.get("origin");
    if (origin && origin !== new URL(request.url).origin) throw new Response("Bad origin", { status: 403 });
  }
  const admin = await getAdmin(env, request);
  if (!admin) {
    const url = new URL(request.url);
    throw redirect(`/admin/login?next=${encodeURIComponent(url.pathname + url.search)}`);
  }
  if (!satisfies(admin, need)) throw new Response("Forbidden", { status: 403 });
  // Subscription lapsed: only billing (and account basics) stay reachable.
  if (!opts.allowLocked && isLocked(await getPlatformState(env))) throw redirect("/admin/billing");
  return admin;
}

// ───────── accounts ─────────
export async function countAdmins(env: AppEnv) {
  return (await first<{ n: number }>(env.DB, "SELECT COUNT(*) AS n FROM admins"))?.n ?? 0;
}

export async function createAdmin(
  env: AppEnv,
  input: { email: string; name: string; password: string; role: AdminRole; locale: Locale },
) {
  const id = uid();
  await run(
    env.DB,
    "INSERT INTO admins (id, email, name, password_hash, role, locale, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    id,
    input.email.trim().toLowerCase(),
    input.name.trim(),
    await hashPassword(input.password, iterations(env)),
    input.role,
    input.locale,
    now(),
  );
  return id;
}

export async function login(env: AppEnv, email: string, password: string) {
  const row = await first<{ id: string; password_hash: string; is_active: number }>(
    env.DB,
    "SELECT id, password_hash, is_active FROM admins WHERE email = ?",
    email.trim().toLowerCase(),
  );
  // Always run a hash to keep timing uniform whether or not the account exists.
  const ok = row
    ? await verifyPassword(password, row.password_hash)
    : (await hashPassword(password, iterations(env)), false);
  if (!ok || !row || !row.is_active) return null;
  // Re-hash when the configured cost changed (e.g. after moving to Workers Paid).
  if (hashIterations(row.password_hash) !== iterations(env)) {
    await run(env.DB, "UPDATE admins SET password_hash = ? WHERE id = ?", await hashPassword(password, iterations(env)), row.id);
  }
  return row.id;
}

// ───────── rate limiting (KV counters) ─────────
/** True while `key` has fewer than `limit` recorded failures. */
export async function underLimit(env: AppEnv, key: string, limit: number) {
  return Number((await env.CACHE.get(`rl:${key}`)) ?? 0) < limit;
}

/** Record one failure for `key` (window restarts on each failure). */
export async function recordFailure(env: AppEnv, key: string, windowSeconds: number) {
  const k = `rl:${key}`;
  const current = Number((await env.CACHE.get(k)) ?? 0);
  await env.CACHE.put(k, String(current + 1), { expirationTtl: Math.max(60, windowSeconds) });
}
