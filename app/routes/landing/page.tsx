import { data } from "react-router";
import { LandingView } from "~/components/landing/landing-view";
import { LockedView, lockedData } from "~/components/store/locked-view";
import { isStoreLocked } from "~/lib/server/platform.server";
import { DEFAULT_THEME } from "~/lib/settings";
import { handleCheckout } from "~/lib/server/checkout.server";
import { envOf } from "~/lib/server/db.server";
import { loadLanding } from "~/lib/server/landing.server";
import { getPublishedPage } from "~/lib/server/pages.server";
import type { Route } from "./+types/page";

export async function loader({ params, context }: Route.LoaderArgs) {
  const env = envOf(context);
  if (await isStoreLocked(env)) {
    const page = await getPublishedPage(env, params.slug);
    if (!page) throw new Response("Not found", { status: 404 });
    return data(lockedData(page.locale, { ...DEFAULT_THEME, ...page.theme }, null), { status: 503 });
  }
  return loadLanding(env, params.slug);
}

export async function action({ params, request, context }: Route.ActionArgs) {
  const page = await getPublishedPage(envOf(context), params.slug);
  if (!page) return { ok: false as const, error: "invalid_page" };
  return handleCheckout(request, context, { locale: page.locale, page });
}

export const meta: Route.MetaFunction = ({ data }) => {
  if (!data || data.kind === "locked") return [{ name: "robots", content: "noindex" }];
  const { page } = data;
  const title = page.seo.title || page.title;
  const tags = [
    { title },
    { property: "og:title", content: title },
    { property: "og:type", content: "product" },
  ];
  if (page.seo.description) tags.push({ name: "description", content: page.seo.description } as never, { property: "og:description", content: page.seo.description });
  if (page.seo.imageUrl) tags.push({ property: "og:image", content: page.seo.imageUrl });
  if (page.theme.primary) tags.push({ name: "theme-color", content: page.theme.primary } as never);
  return tags;
};

export default function LandingPageRoute({ loaderData }: Route.ComponentProps) {
  if (loaderData.kind === "locked") return <LockedView data={loaderData} />;
  return <LandingView data={loaderData} />;
}
