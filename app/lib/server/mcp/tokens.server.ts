/**
 * Personal API tokens for the MCP server. A token acts as its admin: same role, same permissions.
 * Only the SHA-256 of the token is stored (migrations/0006_api_tokens.sql); the plaintext is returned
 * once, by `createToken`, and never again.
 */
import { toAdminUser, type AdminUser } from "../auth.server";
import { first, now, run, uid, type AppEnv } from "../db.server";

export const TOKEN_PREFIX = "kst_";
/** `last_used_at` is written at most this often, so a busy client doesn't write on every call. */
const LAST_USED_EVERY_MS = 5 * 60_000;
const DAY_MS = 86_400_000;

const enc = new TextEncoder();

function b64url(bytes: Uint8Array) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function hashToken(token: string) {
  return b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(token))));
}

export type TokenRow = {
  id: string;
  name: string;
  prefix: string;
  admin_id: string;
  admin_name: string;
  admin_email: string;
  admin_active: boolean;
  last_used_at: number | null;
  expires_at: number | null;
  created_at: number;
};

/** Create a token for `adminId`. `expiresDays` null = never expires. The plaintext is returned once. */
export async function createToken(env: AppEnv, adminId: string, name: string, expiresDays: number | null) {
  const token = TOKEN_PREFIX + b64url(crypto.getRandomValues(new Uint8Array(32)));
  const id = uid();
  const t = now();
  const expiresAt = expiresDays ? t + expiresDays * DAY_MS : null;
  await run(
    env.DB,
    "INSERT INTO api_tokens (id, admin_id, name, token_hash, prefix, last_used_at, expires_at, created_at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?)",
    id,
    adminId,
    name.trim().slice(0, 80),
    await hashToken(token),
    token.slice(0, 8),
    expiresAt,
    t,
  );
  return { id, token, prefix: token.slice(0, 8), expiresAt };
}

/** Tokens, newest first. Never includes the hash. `adminId` limits the list to one member. */
export async function listTokens(env: AppEnv, adminId?: string): Promise<TokenRow[]> {
  const rows = await env.DB.prepare(
    `SELECT t.id, t.name, t.prefix, t.admin_id, a.name AS admin_name, a.email AS admin_email, a.is_active AS admin_active,
       t.last_used_at, t.expires_at, t.created_at
     FROM api_tokens t JOIN admins a ON a.id = t.admin_id
     ${adminId ? "WHERE t.admin_id = ?" : ""} ORDER BY t.created_at DESC`,
  )
    .bind(...(adminId ? [adminId] : []))
    .all<Omit<TokenRow, "admin_active"> & { admin_active: number }>();
  return (rows.results ?? []).map((r) => ({ ...r, admin_active: r.admin_active === 1 }));
}

/** Revoke = delete. Returns false when the token did not exist. */
export async function revokeToken(env: AppEnv, id: string) {
  const r = await run(env.DB, "DELETE FROM api_tokens WHERE id = ?", id);
  return (r.meta?.changes ?? 0) > 0;
}

/**
 * The admin behind a `Authorization: Bearer kst_…` header, or null. The token must be known, not
 * expired, and belong to an active admin. Returns the admin exactly as the session guard would.
 */
export async function authenticate(env: AppEnv, request: Request): Promise<AdminUser | null> {
  const m = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "");
  if (!m || !m[1].startsWith(TOKEN_PREFIX) || m[1].length > 100) return null;

  type Row = Parameters<typeof toAdminUser>[0] & { token_id: string; last_used_at: number | null; expires_at: number | null };
  const row = await first<Row>(
    env.DB,
    `SELECT t.id AS token_id, t.last_used_at, t.expires_at, a.id, a.email, a.name, a.role, a.locale, a.job, a.permissions
     FROM api_tokens t JOIN admins a ON a.id = t.admin_id
     WHERE t.token_hash = ? AND a.is_active = 1`,
    await hashToken(m[1]),
  );
  if (!row) return null;

  const t = now();
  if (row.expires_at != null && row.expires_at <= t) return null;
  if (row.last_used_at == null || t - row.last_used_at >= LAST_USED_EVERY_MS) {
    await run(env.DB, "UPDATE api_tokens SET last_used_at = ? WHERE id = ?", t, row.token_id);
  }
  const { token_id: _tokenId, last_used_at: _used, expires_at: _expires, ...admin } = row;
  return toAdminUser(admin);
}
