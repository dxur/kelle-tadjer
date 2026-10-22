import { getCatalog } from "~/lib/server/catalog.server";
import { envOf } from "~/lib/server/db.server";
import { getSettings } from "~/lib/server/settings.server";
import { localePath } from "~/lib/store";
import type { Route } from "./+types/sitemap";

export async function loader({ request, context }: Route.LoaderArgs) {
  const env = envOf(context);
  const origin = new URL(request.url).origin;
  const [settings, { products, categories }] = await Promise.all([getSettings(env), getCatalog(env)]);
  const paths = ["/", ...categories.map((c) => `/category/${c.slug}`), ...products.map((p) => `/product/${p.slug}`)];
  const urls = paths.flatMap((p) =>
    settings.locales.map((l) => `<url><loc>${origin}${localePath(l, settings.defaultLocale, p)}</loc></url>`),
  );
  return new Response(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.join("")}</urlset>`, {
    headers: { "content-type": "application/xml", "cache-control": "public, max-age=3600" },
  });
}
