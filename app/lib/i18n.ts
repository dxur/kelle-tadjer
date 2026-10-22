import { createContext, useContext } from "react";
import ar from "~/i18n/ar";
import en, { type MessageKey } from "~/i18n/en";
import fr from "~/i18n/fr";

export const LOCALES = ["ar", "fr", "en"] as const;
export type Locale = (typeof LOCALES)[number];
export type { MessageKey };

/** Translatable content stored in the database: one string per locale. */
export type Localized = Partial<Record<Locale, string>>;

export const LOCALE_LABELS: Record<Locale, string> = { ar: "العربية", fr: "Français", en: "English" };

const DICTS: Record<Locale, Record<MessageKey, string>> = { ar, fr, en };

export function isLocale(v: unknown): v is Locale {
  return typeof v === "string" && (LOCALES as readonly string[]).includes(v);
}

export function dirOf(locale: Locale): "rtl" | "ltr" {
  return locale === "ar" ? "rtl" : "ltr";
}

/** Read a localized value, falling back to the given locale, then to any non-empty value. */
export function pick(value: Localized | null | undefined, locale: Locale, fallback?: Locale): string {
  if (!value) return "";
  return value[locale] || (fallback && value[fallback]) || Object.values(value).find(Boolean) || "";
}

export function parseLocalized(json: string | null | undefined): Localized {
  if (!json) return {};
  try {
    const v = JSON.parse(json);
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

export type TFunction = (key: MessageKey, vars?: Record<string, string | number>) => string;

export function createT(locale: Locale): TFunction {
  const dict = DICTS[locale] ?? DICTS.en;
  return (key, vars) => {
    let s = dict[key] ?? DICTS.en[key] ?? key;
    if (vars) for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(v));
    return s;
  };
}

export type I18n = { locale: Locale; dir: "rtl" | "ltr"; t: TFunction };

export const I18nContext = createContext<I18n>({ locale: "ar", dir: "rtl", t: createT("ar") });

export function useI18n() {
  return useContext(I18nContext);
}

export function makeI18n(locale: Locale): I18n {
  return { locale, dir: dirOf(locale), t: createT(locale) };
}
