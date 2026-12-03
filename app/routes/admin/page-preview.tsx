import { useEffect, useState } from "react";
import { LandingView } from "~/components/landing/landing-view";
import { requireAdmin } from "~/lib/server/auth.server";
import { envOf } from "~/lib/server/db.server";
import { loadLanding } from "~/lib/server/landing.server";
import { loadPage } from "~/lib/server/pages.server";
import type { LandingPage } from "~/lib/types";
import type { Route } from "./+types/page-preview";

/** Renders any page (including drafts) for admins. The editor streams unsaved changes via postMessage. */
export async function loader({ params, request, context }: Route.LoaderArgs) {
  const env = envOf(context);
  await requireAdmin(env, request, "marketing.manage");
  const page = await loadPage(env, "id", params.id);
  if (!page) throw new Response("Not found", { status: 404 });
  return loadLanding(env, page.slug, page);
}

export const meta: Route.MetaFunction = () => [{ name: "robots", content: "noindex" }];

export default function Preview({ loaderData }: Route.ComponentProps) {
  const [draft, setDraft] = useState<LandingPage>(loaderData.page);
  useEffect(() => setDraft(loaderData.page), [loaderData.page]);
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== window.location.origin) return;
      const data = e.data as { type?: string; page?: LandingPage };
      if (data?.type === "kelle:preview" && data.page) setDraft(data.page);
    };
    window.addEventListener("message", onMessage);
    window.parent?.postMessage({ type: "kelle:preview-ready" }, window.location.origin);
    return () => window.removeEventListener("message", onMessage);
  }, []);
  return <LandingView data={loaderData} page={draft} />;
}
