import { Clock, Globe, Mail, Menu, MessageCircle, Phone, ShoppingBag, Truck, X } from "lucide-react";
import { useEffect, useState } from "react";
import { data, Link, NavLink, Outlet, redirect, useLocation } from "react-router";
import { LockedView, lockedData } from "~/components/store/locked-view";
import { FeatureIcon, SocialLinks } from "~/components/store/bits";
import { useCart, useHeadHtml, usePixels } from "~/lib/client";
import { I18nContext, isLocale, LOCALE_LABELS, makeI18n, type Locale } from "~/lib/i18n";
import { getCatalog } from "~/lib/server/catalog.server";
import { envOf } from "~/lib/server/db.server";
import { isStoreLocked } from "~/lib/server/platform.server";
import { getSettings } from "~/lib/server/settings.server";
import { fontHref, themeCss, toPublicSettings } from "~/lib/settings";
import { localePath, stripLocale, useStore, type StoreData } from "~/lib/store";
import { cn, waNumber } from "~/lib/utils";
import type { Route } from "./+types/layout";

export async function loader({ params, request, context }: Route.LoaderArgs) {
  const env = envOf(context);
  const url = new URL(request.url);

  const [settings, locked] = await Promise.all([getSettings(env), isStoreLocked(env)]);
  const lang = params.lang;
  if (lang !== undefined) {
    if (!isLocale(lang) || !settings.locales.includes(lang)) throw new Response("Not found", { status: 404 });
    if (lang === settings.defaultLocale) {
      throw redirect(stripLocale(url.pathname, [lang]) + url.search, 301);
    }
  }
  const locale: Locale = lang ?? settings.defaultLocale;
  if (locked) return data(lockedData(locale, settings.theme, toPublicSettings(settings)), { status: 503 });
  const { categories } = await getCatalog(env);
  return {
    kind: "store" as const,
    htmlLocale: locale,
    locale,
    settings: toPublicSettings(settings),
    categories,
  } satisfies StoreData;
}

export default function StoreLayout({ loaderData }: Route.ComponentProps) {
  if (loaderData.kind === "locked") return <LockedView data={loaderData} />;
  const i18n = makeI18n(loaderData.locale);
  const { settings } = loaderData;
  return (
    <I18nContext.Provider value={i18n}>
      <link rel="stylesheet" href={fontHref(settings.theme.font)} precedence="default" />
      <style dangerouslySetInnerHTML={{ __html: themeCss(settings.theme) + settings.advanced.customCss.replace(/<\/style/gi, "") }} />
      {settings.faviconUrl ? <link rel="icon" href={settings.faviconUrl} /> : null}
      <StoreShell>
        <Outlet />
      </StoreShell>
    </I18nContext.Provider>
  );
}

function StoreShell({ children }: { children: React.ReactNode }) {
  const store = useStore();
  const { settings, t } = store;
  usePixels(settings.tracking);
  useHeadHtml(settings.advanced.headHtml);
  const { pathname } = useLocation();
  return (
    <div className="flex min-h-dvh flex-col">
      <Header />
      <main className="flex-1">{children}</main>
      <Footer />
      {settings.contact.whatsapp ? (
        <a
          href={`https://wa.me/${waNumber(settings.contact.whatsapp)}`}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={t("store.whatsapp")}
          className={cn(
            "fixed z-30 grid size-13 place-items-center rounded-full bg-[#25D366] text-white shadow-lg transition hover:scale-105 [inset-inline-end:1.25rem]",
            // the product page has a sticky buy bar on phones: stay above it
            /\/product\//.test(pathname) ? "bottom-24 md:bottom-5" : "bottom-5",
          )}
        >
          <svg viewBox="0 0 24 24" className="size-7" fill="currentColor" aria-hidden>
            <path d="M17.47 14.38c-.3-.15-1.76-.87-2.03-.97-.27-.1-.47-.15-.67.15-.2.3-.77.97-.94 1.16-.17.2-.35.22-.64.07-.3-.15-1.26-.46-2.39-1.47-.88-.79-1.48-1.76-1.65-2.06-.17-.3-.02-.46.13-.6.13-.14.3-.35.45-.52.15-.17.2-.3.3-.5.1-.2.05-.37-.03-.52-.07-.15-.67-1.61-.92-2.2-.24-.58-.49-.5-.67-.51h-.57c-.2 0-.52.07-.79.37-.27.3-1.04 1.02-1.04 2.48 0 1.46 1.07 2.88 1.21 3.07.15.2 2.1 3.2 5.08 4.49.71.3 1.26.49 1.7.63.71.22 1.36.19 1.87.12.57-.09 1.76-.72 2-1.41.25-.7.25-1.29.18-1.41-.08-.13-.27-.2-.57-.35M12.05 21.79h-.01a9.87 9.87 0 0 1-5.03-1.38l-.36-.21-3.74.98 1-3.65-.24-.37a9.86 9.86 0 0 1-1.51-5.26c0-5.45 4.44-9.88 9.9-9.88 2.64 0 5.12 1.03 6.99 2.9a9.83 9.83 0 0 1 2.89 6.99c0 5.45-4.44 9.88-9.89 9.88M20.46 3.49A11.82 11.82 0 0 0 12.05 0C5.5 0 .16 5.34.16 11.89c0 2.1.55 4.14 1.59 5.95L.06 24l6.31-1.65a11.88 11.88 0 0 0 5.68 1.45h.01c6.55 0 11.89-5.34 11.89-11.89 0-3.18-1.24-6.16-3.48-8.41" />
          </svg>
        </a>
      ) : null}
    </div>
  );
}

function LanguageSwitch({ className }: { className?: string }) {
  const { settings, locale } = useStore();
  const { pathname, search } = useLocation();
  if (settings.locales.length < 2) return null;
  const base = stripLocale(pathname, settings.locales);
  return (
    <div className={cn("flex items-center gap-1", className)}>
      <Globe className="size-4 text-muted" aria-hidden />
      {settings.locales.map((l) => (
        <Link
          key={l}
          to={localePath(l, settings.defaultLocale, base) + search}
          reloadDocument
          hrefLang={l}
          className={cn(
            "rounded-md px-2 py-1 text-xs font-semibold transition",
            l === locale ? "bg-primary/10 text-primary" : "text-muted hover:text-fg",
          )}
        >
          {LOCALE_LABELS[l]}
        </Link>
      ))}
    </div>
  );
}

function Header() {
  const { settings, categories, href, tr, t, storeName } = useStore();
  const { count } = useCart();
  const [open, setOpen] = useState(false);
  const location = useLocation();
  useEffect(() => setOpen(false), [location.pathname]);

  return (
    <>
      <header className="sticky top-0 z-40 border-b border-line bg-surface/90 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-6xl items-center gap-3 px-4">
          <button className="-ms-2 grid size-10 place-items-center rounded-lg md:hidden" onClick={() => setOpen(true)} aria-label={t("store.menu")}>
            <Menu className="size-5" />
          </button>
          <Link to={href("/")} className="flex min-w-0 items-center gap-2 max-md:absolute max-md:left-1/2 max-md:-translate-x-1/2">
            {settings.logoUrl ? (
              <img src={settings.logoUrl} alt={storeName} className="h-10 w-auto max-w-[160px] object-contain" />
            ) : (
              <span className="truncate text-xl font-extrabold tracking-tight text-primary">{storeName}</span>
            )}
          </Link>
          <nav className="mx-auto hidden items-center gap-1 md:flex">
            <NavLink to={href("/")} end className={({ isActive }) => navCls(isActive)}>
              {t("store.home")}
            </NavLink>
            {categories.slice(0, 6).map((c) => (
              <NavLink key={c.id} to={href(`/category/${c.slug}`)} className={({ isActive }) => navCls(isActive)}>
                {tr(c.name)}
              </NavLink>
            ))}
          </nav>
          <div className="ms-auto flex items-center gap-2 md:ms-0">
            <LanguageSwitch className="hidden md:flex" />
            <Link to={href("/cart")} className="relative grid size-10 place-items-center rounded-lg transition hover:bg-black/5" aria-label={t("store.cart")}>
              <ShoppingBag className="size-5.5" />
              {count > 0 ? (
                <span className="absolute -top-0.5 grid h-5 min-w-5 place-items-center rounded-full bg-primary px-1 text-[11px] font-bold text-on-primary [inset-inline-end:-2px]">
                  {count}
                </span>
              ) : null}
            </Link>
          </div>
        </div>
      </header>

      {/* mobile drawer */}
      <div className={cn("fixed inset-0 z-50 md:hidden", open ? "" : "pointer-events-none")} aria-hidden={!open}>
        <div className={cn("absolute inset-0 bg-black/40 transition-opacity", open ? "opacity-100" : "opacity-0")} onClick={() => setOpen(false)} />
        <aside
          className={cn(
            "absolute inset-y-0 flex w-[82%] max-w-xs flex-col bg-surface shadow-2xl transition-transform duration-300 [inset-inline-start:0]",
            open ? "translate-x-0" : "ltr:-translate-x-full rtl:translate-x-full",
          )}
        >
          <div className="flex items-center justify-between border-b border-line p-4">
            <span className="text-lg font-extrabold text-primary">{storeName}</span>
            <button onClick={() => setOpen(false)} className="grid size-9 place-items-center rounded-lg" aria-label={t("common.close")}>
              <X className="size-5" />
            </button>
          </div>
          <nav className="grid gap-1 p-3">
            <Link to={href("/")} className="rounded-lg px-3 py-3 font-semibold hover:bg-bg">
              {t("store.home")}
            </Link>
            {categories.map((c) => (
              <Link key={c.id} to={href(`/category/${c.slug}`)} className="rounded-lg px-3 py-3 font-semibold hover:bg-bg">
                {tr(c.name)}
              </Link>
            ))}
            <Link to={href("/cart")} className="rounded-lg px-3 py-3 font-semibold hover:bg-bg">
              {t("store.cart")} {count ? `(${count})` : ""}
            </Link>
          </nav>
          <div className="mt-auto border-t border-line p-4">
            <LanguageSwitch />
          </div>
        </aside>
      </div>
    </>
  );
}

const navCls = (active: boolean) =>
  cn("rounded-lg px-3 py-2 text-sm font-semibold transition", active ? "text-primary" : "text-muted hover:text-fg");

function Footer() {
  const { settings, tr, t, href, storeName, categories } = useStore();
  const about = tr(settings.footer.about) || tr(settings.tagline) || tr(settings.hero.subtitle);
  const { contact } = settings;
  const item = "flex items-center gap-2.5";
  const icon = "size-4 shrink-0 text-primary";
  return (
    <footer className="mt-20 border-t border-line bg-surface">
      <div className="mx-auto grid max-w-6xl gap-10 px-4 py-12 sm:grid-cols-2 md:grid-cols-[1.4fr_1fr_1fr]">
        <div className="sm:col-span-2 md:col-span-1">
          {settings.logoUrl ? (
            <img src={settings.logoUrl} alt={storeName} className="h-10 w-auto max-w-[160px] object-contain" />
          ) : (
            <p className="text-xl font-extrabold text-primary">{storeName}</p>
          )}
          {about ? <p className="mt-3 max-w-sm text-sm leading-7 text-muted">{about}</p> : null}
          <SocialLinks contact={contact} className="mt-4" />
        </div>
        <div>
          <p className="mb-4 text-sm font-bold">{t("store.shop")}</p>
          <ul className="grid gap-2.5 text-sm text-muted">
            <li>
              <Link to={href("/")} className="hover:text-primary">
                {t("store.home")}
              </Link>
            </li>
            {categories.slice(0, 5).map((c) => (
              <li key={c.id}>
                <Link to={href(`/category/${c.slug}`)} className="hover:text-primary">
                  {tr(c.name)}
                </Link>
              </li>
            ))}
            <li>
              <Link to={href("/cart")} className="hover:text-primary">
                {t("store.cart")}
              </Link>
            </li>
          </ul>
        </div>
        <div>
          <p className="mb-4 text-sm font-bold">{t("store.contact")}</p>
          <ul className="grid gap-3 text-sm text-muted">
            {contact.phone ? (
              <li>
                <a href={`tel:${contact.phone}`} className={cn(item, "hover:text-primary")}>
                  <Phone className={icon} />
                  <span dir="ltr">{contact.phone}</span>
                </a>
              </li>
            ) : null}
            {contact.whatsapp ? (
              <li>
                <a href={`https://wa.me/${waNumber(contact.whatsapp)}`} target="_blank" rel="noopener noreferrer" className={cn(item, "hover:text-primary")}>
                  <MessageCircle className={icon} />
                  WhatsApp
                </a>
              </li>
            ) : null}
            {contact.email ? (
              <li>
                <a href={`mailto:${contact.email}`} className={cn(item, "hover:text-primary")}>
                  <Mail className={icon} />
                  <span dir="ltr">{contact.email}</span>
                </a>
              </li>
            ) : null}
            {tr(contact.hours) ? (
              <li className={item}>
                <Clock className={icon} />
                {tr(contact.hours)}
              </li>
            ) : null}
            <li className={item}>
              <FeatureIcon name="cash" className={icon} />
              {t("store.cod")}
            </li>
            <li className={item}>
              <Truck className={icon} />
              {t("store.deliveryAll")}
            </li>
          </ul>
        </div>
      </div>
      <div className="border-t border-line px-4 pt-5 pb-24 text-center text-xs text-muted md:pb-5">
        © {new Date().getFullYear()} {storeName}
      </div>
    </footer>
  );
}
