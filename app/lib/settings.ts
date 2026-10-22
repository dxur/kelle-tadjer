import type { Locale, Localized } from "./i18n";

export type Theme = {
  primary: string;
  primaryText: string;
  background: string;
  surface: string;
  text: string;
  muted: string;
  border: string;
  radius: number; // px
  font: string;
};

export const FONTS = ["Cairo", "Tajawal", "IBM Plex Sans Arabic", "Almarai", "Readex Pro", "Inter"] as const;

export type StoreSettings = {
  name: Localized;
  tagline: Localized;
  logoUrl: string | null;
  faviconUrl: string | null;
  defaultLocale: Locale;
  locales: Locale[];
  currency: string;
  timezone: string;
  theme: Theme;
  hero: { title: Localized; subtitle: Localized; imageUrl: string | null; cta: Localized };
  features: Array<{ icon: string; title: Localized; text: Localized }>;
  contact: {
    phone: string;
    whatsapp: string;
    email: string;
    instagram: string;
    facebook: string;
    tiktok: string;
    hours: Localized;
  };
  footer: { about: Localized };
  checkout: {
    requireCommune: boolean;
    requireAddressForHome: boolean;
    showNotes: boolean;
    /** Flag orders when the same phone ordered within this many hours (0 = off). */
    duplicateWindowHours: number;
    thankYou: Localized;
  };
  tracking: {
    metaPixelId: string;
    metaCapiToken: string; // secret — never sent to the browser
    metaTestCode: string;
    tiktokPixelId: string;
    tiktokAccessToken: string; // secret
  };
  integrations: {
    sheetWebhookUrl: string; // secret-ish
  };
  advanced: { customCss: string; headHtml: string };
};

/** Keys that must never reach the browser. */
export type PublicSettings = Omit<StoreSettings, "tracking" | "integrations"> & {
  tracking: Pick<StoreSettings["tracking"], "metaPixelId" | "tiktokPixelId">;
};

export const DEFAULT_THEME: Theme = {
  primary: "#b0305f",
  primaryText: "#ffffff",
  background: "#fbf7f8",
  surface: "#ffffff",
  text: "#1d1418",
  muted: "#7a6b71",
  border: "#eee3e7",
  radius: 14,
  font: "Cairo",
};

export const DEFAULT_SETTINGS: StoreSettings = {
  name: { ar: "متجري", fr: "Ma boutique", en: "My store" },
  tagline: {},
  logoUrl: null,
  faviconUrl: null,
  defaultLocale: "ar",
  locales: ["ar", "fr"],
  currency: "DZD",
  timezone: "Africa/Algiers",
  theme: DEFAULT_THEME,
  hero: {
    title: {},
    subtitle: {
      ar: "الدفع عند الاستلام • توصيل لجميع الولايات",
      fr: "Paiement à la livraison • Livraison 58 wilayas",
      en: "Cash on delivery • Nationwide shipping",
    },
    imageUrl: null,
    cta: { ar: "تسوّق الآن", fr: "Acheter maintenant", en: "Shop now" },
  },
  features: [
    {
      icon: "cash",
      title: { ar: "الدفع عند الاستلام", fr: "Paiement à la livraison", en: "Cash on delivery" },
      text: { ar: "اشترِ بكل ثقة وأمان", fr: "Achetez en toute confiance", en: "Buy with confidence" },
    },
    {
      icon: "truck",
      title: { ar: "توصيل سريع", fr: "Livraison rapide", en: "Fast delivery" },
      text: { ar: "لجميع الولايات", fr: "Partout en Algérie", en: "Nationwide" },
    },
    {
      icon: "heart",
      title: { ar: "خدمة الزبائن", fr: "Service client", en: "Customer care" },
      text: { ar: "من 9 صباحاً إلى 10 مساءً", fr: "De 9h à 22h", en: "9am – 10pm" },
    },
  ],
  contact: { phone: "", whatsapp: "", email: "", instagram: "", facebook: "", tiktok: "", hours: {} },
  footer: { about: {} },
  checkout: {
    requireCommune: true,
    requireAddressForHome: false,
    showNotes: true,
    duplicateWindowHours: 24,
    thankYou: {},
  },
  tracking: { metaPixelId: "", metaCapiToken: "", metaTestCode: "", tiktokPixelId: "", tiktokAccessToken: "" },
  integrations: { sheetWebhookUrl: "" },
  advanced: { customCss: "", headHtml: "" },
};

type AnyObj = Record<string, unknown>;

/** Deep-merge stored settings over defaults so new fields always exist. */
export function mergeSettings(stored: unknown): StoreSettings {
  return deepMerge(DEFAULT_SETTINGS as unknown as AnyObj, (stored ?? {}) as AnyObj) as unknown as StoreSettings;
}

function deepMerge(base: AnyObj, over: AnyObj): AnyObj {
  const out: AnyObj = { ...base };
  for (const [k, v] of Object.entries(over)) {
    const b = base[k];
    if (v && typeof v === "object" && !Array.isArray(v) && b && typeof b === "object" && !Array.isArray(b)) {
      out[k] = deepMerge(b as AnyObj, v as AnyObj);
    } else if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

export function toPublicSettings(s: StoreSettings): PublicSettings {
  const { tracking, integrations: _i, ...rest } = s;
  return { ...rest, tracking: { metaPixelId: tracking.metaPixelId, tiktokPixelId: tracking.tiktokPixelId } };
}

export function themeCss(theme: Theme, selector = ":root") {
  return `${selector}{--c-primary:${theme.primary};--c-on-primary:${theme.primaryText};--c-bg:${theme.background};--c-surface:${theme.surface};--c-text:${theme.text};--c-muted:${theme.muted};--c-border:${theme.border};--radius:${theme.radius}px;--font:"${theme.font}"}`;
}

/** Weights each family actually ships — Google Fonts rejects the whole request if one is missing. */
const FONT_WEIGHTS: Record<string, string> = {
  Cairo: "400;500;600;700;800",
  Tajawal: "400;500;700;800",
  "IBM Plex Sans Arabic": "400;500;600;700",
  Almarai: "400;700;800",
  "Readex Pro": "400;500;600;700",
  Inter: "400;500;600;700;800",
};

export function fontHref(font: string) {
  const family = font.replaceAll(" ", "+");
  return `https://fonts.googleapis.com/css2?family=${family}:wght@${FONT_WEIGHTS[font] ?? "400;700"}&display=swap`;
}
