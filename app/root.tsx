import { isRouteErrorResponse, Links, Meta, Outlet, Scripts, ScrollRestoration, useMatches } from "react-router";

import type { Route } from "./+types/root";
import "./app.css";
import { Toaster } from "./components/ui";
import { dirOf, isLocale, makeI18n, type Locale } from "./lib/i18n";

export const links: Route.LinksFunction = () => [
  { rel: "preconnect", href: "https://fonts.googleapis.com" },
  { rel: "preconnect", href: "https://fonts.gstatic.com", crossOrigin: "anonymous" },
];

/** Any route loader may return `htmlLocale`; the deepest one decides <html lang dir>. */
function useHtmlLocale(): Locale {
  const matches = useMatches();
  for (let i = matches.length - 1; i >= 0; i--) {
    const data = matches[i].loaderData as { htmlLocale?: string } | undefined;
    if (data && isLocale(data.htmlLocale)) return data.htmlLocale;
  }
  return "ar";
}

export function Layout({ children }: { children: React.ReactNode }) {
  const locale = useHtmlLocale();
  return (
    <html lang={locale} dir={dirOf(locale)}>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <Meta />
        <Links />
      </head>
      <body>
        {children}
        <Toaster />
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

export default function App() {
  return <Outlet />;
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  const locale = useHtmlLocale();
  const { t } = makeI18n(locale);
  const is404 = isRouteErrorResponse(error) && error.status === 404;
  let details: string | undefined;
  if (import.meta.env.DEV && error instanceof Error) details = error.stack;
  else if (!is404) console.error(error);

  return (
    <main className="grid min-h-dvh place-items-center p-6">
      <div className="max-w-md text-center">
        <p className="text-7xl font-extrabold text-primary">{is404 ? "404" : "!"}</p>
        <h1 className="mt-3 text-xl font-bold">{is404 ? t("error.notFound") : t("error.generic")}</h1>
        <a href="/" className="mt-6 inline-flex rounded-full bg-primary px-6 py-2.5 text-sm font-semibold text-on-primary">
          {t("error.home")}
        </a>
        {details ? (
          <pre className="mt-8 overflow-x-auto rounded-lg bg-black/5 p-4 text-start text-xs" dir="ltr">
            {details}
          </pre>
        ) : null}
      </div>
    </main>
  );
}
