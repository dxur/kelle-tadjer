import { CheckCircle2 } from "lucide-react";
import { data } from "react-router";
import { LockedView, lockedData } from "~/components/store/locked-view";
import { isStoreLocked } from "~/lib/server/platform.server";
import { usePixels } from "~/lib/client";
import { makeI18n, I18nContext } from "~/lib/i18n";
import { formatMoney } from "~/lib/money";
import { envOf, first } from "~/lib/server/db.server";
import { resolvePixels } from "~/lib/server/integrations.server";
import { getPublishedPage } from "~/lib/server/pages.server";
import { getSettings } from "~/lib/server/settings.server";
import { thumbUrl } from "~/lib/images";
import { DEFAULT_THEME, fontHref, themeCss } from "~/lib/settings";
import type { Route } from "./+types/thanks";

export async function loader({ params, request, context }: Route.LoaderArgs) {
  const env = envOf(context);
  const [page, settings] = await Promise.all([getPublishedPage(env, params.slug), getSettings(env)]);
  if (!page) throw new Response("Not found", { status: 404 });
  if (await isStoreLocked(env)) return data(lockedData(page.locale, { ...DEFAULT_THEME, ...page.theme }, null), { status: 503 });
  const orderId = new URL(request.url).searchParams.get("o") ?? "";
  const order = orderId
    ? await first<{ number: number; total: number }>(
        env.DB,
        "SELECT number, total FROM orders WHERE id = ? AND page_id = ? AND created_at > ?",
        orderId,
        page.id,
        Date.now() - 86_400_000,
      )
    : null;
  const form = page.blocks.find((b) => b.type === "order_form");
  return {
    kind: "thanks" as const,
    htmlLocale: page.locale,
    page: { slug: page.slug, title: page.title, locale: page.locale, theme: page.theme, faviconUrl: page.seo.faviconUrl ?? null },
    thankYou: form?.type === "order_form" ? form.thankYou : "",
    order,
    currency: settings.currency,
    pixels: resolvePixels(settings, page),
  };
}

export const meta: Route.MetaFunction = ({ data }) => [{ title: data && data.kind === "thanks" ? data.page.title : "" }, { name: "robots", content: "noindex" }];

export default function Thanks({ loaderData }: Route.ComponentProps) {
  if (loaderData.kind === "locked") return <LockedView data={loaderData} />;
  return <ThanksView data={loaderData} />;
}

function ThanksView({ data: d }: { data: Extract<Route.ComponentProps["loaderData"], { kind: "thanks" }> }) {
  const { page, order, thankYou, currency, pixels } = d;
  const i18n = makeI18n(page.locale);
  const theme = { ...DEFAULT_THEME, ...page.theme };
  usePixels(pixels);
  return (
    <I18nContext.Provider value={i18n}>
      <link rel="stylesheet" href={fontHref(theme.font)} precedence="default" />
      <style dangerouslySetInnerHTML={{ __html: themeCss(theme) }} />
      {page.faviconUrl ? <link rel="icon" href={thumbUrl(page.faviconUrl)!} /> : null}
      <main className="mx-auto grid min-h-dvh max-w-md place-items-center px-5">
        <div className="card w-full p-8 text-center">
          <CheckCircle2 className="mx-auto size-16 text-primary" strokeWidth={1.6} />
          <h1 className="mt-4 text-2xl font-extrabold">{i18n.t("order.thanksTitle")}</h1>
          {order ? (
            <p className="mt-2 text-muted">
              {i18n.t("order.number")} <span className="font-bold text-fg tabular">#{order.number}</span> ·{" "}
              <span className="tabular">{formatMoney(order.total, currency, page.locale)}</span>
            </p>
          ) : null}
          <p className="mt-4 leading-7 whitespace-pre-line">{thankYou || i18n.t("landing.thanksText")}</p>
          <a href={`/p/${page.slug}`} className="mt-6 inline-flex text-sm font-semibold text-primary">
            ← {i18n.t("landing.back")}
          </a>
        </div>
      </main>
    </I18nContext.Provider>
  );
}
