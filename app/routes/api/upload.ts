import { requireAdmin } from "~/lib/server/auth.server";
import { envOf, uid } from "~/lib/server/db.server";
import type { Route } from "./+types/upload";

const TYPES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/avif": "avif",
  "image/gif": "gif",
  "video/mp4": "mp4",
};
const MAX_BYTES = 15 * 1024 * 1024;

const HASH = /^[a-f0-9]{64}$/;
const hashPrefix = (hash: string) => `m/${hash.slice(0, 2)}/${hash}.`;

/**
 * Admin-only upload to R2. Returns { url } served by the worker at /media/<key>.
 *
 * Deduplication: the browser sends the SHA-256 of the original file. Files are stored under that
 * fingerprint (m/ab/<sha256>.webp), so the same image is only ever stored once.
 *   • form { hash }            → { url } if it already exists, else { exists: false }
 *   • form { hash, file, thumb } → stores it (or returns the existing one)
 */
export async function action({ request, context }: Route.ActionArgs) {
  const env = envOf(context);
  await requireAdmin(env, request, ["catalog.manage", "marketing.manage", "production.manage"]);
  const form = await request.formData();
  const rawHash = String(form.get("hash") ?? "").toLowerCase();
  const hash = HASH.test(rawHash) ? rawHash : null;

  if (hash) {
    const existing = await env.MEDIA.list({ prefix: hashPrefix(hash), limit: 1 });
    if (existing.objects[0]) return Response.json({ url: `/media/${existing.objects[0].key}`, existing: true });
  }

  const file = form.get("file");
  if (!(file instanceof File)) {
    return hash ? Response.json({ exists: false }) : Response.json({ error: "no_file" }, { status: 400 });
  }
  const ext = TYPES[file.type];
  if (!ext) return Response.json({ error: "unsupported_type" }, { status: 415 });
  if (file.size > MAX_BYTES) return Response.json({ error: "too_large" }, { status: 413 });

  const d = new Date();
  const key = hash
    ? `${hashPrefix(hash)}${ext}`
    : `u/${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/${uid()}.${ext}`;
  const meta = { httpMetadata: { contentType: file.type, cacheControl: "public, max-age=31536000, immutable" } };
  const thumb = form.get("thumb");
  await Promise.all([
    env.MEDIA.put(key, file.stream(), meta),
    thumb instanceof File && thumb.type === file.type && thumb.size <= MAX_BYTES
      ? env.MEDIA.put(key.replace(/(\.[a-z0-9]+)$/, "_w640$1"), thumb.stream(), meta)
      : null,
  ]);
  return Response.json({ url: `/media/${key}` });
}
