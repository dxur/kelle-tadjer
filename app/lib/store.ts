import { useRouteLoaderData } from "react-router";
import { pick, useI18n, type Locale, type Localized } from "./i18n";
import { formatMoney } from "./money";
import type { PublicSettings } from "./settings";
import type { Category } from "./types";

export type StoreData = {
  kind: "store";
  htmlLocale: Locale;
  locale: Locale;
  settings: PublicSettings;
  categories: Category[];
};

export function localePath(locale: Locale, defaultLocale: Locale, path: string) {
  const clean = path.startsWith("/") ? path : `/${path}`;
  if (locale === defaultLocale) return clean;
  return clean === "/" ? `/${locale}` : `/${locale}${clean}`;
}

/** Strip a leading /xx locale prefix. */
export function stripLocale(pathname: string, locales: readonly string[]) {
  const m = pathname.match(/^\/([a-z]{2})(\/.*)?$/);
  if (m && locales.includes(m[1])) return m[2] || "/";
  return pathname;
}

export function useStore() {
  const data = useRouteLoaderData("routes/store/layout") as StoreData;
  const { t } = useI18n();
  const { locale, settings } = data;
  return {
    ...data,
    t,
    money: (minor: number | null | undefined) => formatMoney(minor, settings.currency, locale),
    href: (path: string) => localePath(locale, settings.defaultLocale, path),
    tr: (value: Localized | null | undefined) => pick(value, locale, settings.defaultLocale),
    storeName: pick(settings.name, locale, settings.defaultLocale),
  };
}
