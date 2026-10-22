/**
 * Uploaded images get a small companion stored next to the original:
 *   /media/u/2026/09/<id>.webp  →  /media/u/2026/09/<id>_w640.webp
 * The worker falls back to the original when a thumbnail doesn't exist (older uploads, GIFs),
 * so these helpers are always safe to use.
 */
export const THUMB_WIDTH = 640;

export function thumbUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  if (!url.startsWith("/media/") || url.includes("_w640.")) return url;
  return url.replace(/(\.[a-z0-9]+)$/i, `_w${THUMB_WIDTH}$1`);
}

/** src/srcSet/sizes for responsive <img>: thumbnail for small slots, original for large screens. */
export function responsiveImage(url: string | null | undefined, sizes: string) {
  if (!url) return {};
  const thumb = thumbUrl(url);
  if (!thumb || thumb === url) return { src: url };
  return { src: thumb, srcSet: `${thumb} ${THUMB_WIDTH}w, ${url} 1600w`, sizes };
}
