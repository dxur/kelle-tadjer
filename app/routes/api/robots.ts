import type { Route } from "./+types/robots";

export function loader({ request }: Route.LoaderArgs) {
  const origin = new URL(request.url).origin;
  return new Response(
    ["User-agent: *", "Disallow: /admin", "Disallow: /api", "Disallow: /cart", "Disallow: /checkout", "", `Sitemap: ${origin}/sitemap.xml`].join("\n"),
    { headers: { "content-type": "text/plain", "cache-control": "public, max-age=3600" } },
  );
}
