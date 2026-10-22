import { Clock, MessageCircle, Phone } from "lucide-react";
import { SocialLinks } from "~/components/store/bits";
import { I18nContext, makeI18n, pick, type Locale } from "~/lib/i18n";
import { fontHref, themeCss, type PublicSettings, type Theme } from "~/lib/settings";
import { waNumber } from "~/lib/utils";

export type LockedData = {
  kind: "locked";
  htmlLocale: Locale;
  locale: Locale;
  theme: Theme;
  /** Store branding; omitted for landing pages, which stay brand-independent. */
  brand: { name: string; logoUrl: string | null; contact: PublicSettings["contact"] } | null;
};

export function lockedData(locale: Locale, theme: Theme, settings: PublicSettings | null): LockedData {
  return {
    kind: "locked",
    htmlLocale: locale,
    locale,
    theme,
    brand: settings
      ? { name: pick(settings.name, locale, settings.defaultLocale), logoUrl: settings.logoUrl, contact: settings.contact }
      : null,
  };
}

/** "Temporarily unavailable" page shown to visitors while the platform subscription is inactive. */
export function LockedView({ data }: { data: LockedData }) {
  const { t } = makeI18n(data.locale);
  const { brand, theme } = data;
  const whatsapp = brand?.contact.whatsapp ? waNumber(brand.contact.whatsapp) : "";
  return (
    <I18nContext.Provider value={makeI18n(data.locale)}>
      <link rel="stylesheet" href={fontHref(theme.font)} precedence="default" />
      <style dangerouslySetInnerHTML={{ __html: themeCss(theme) }} />
      <main className="relative grid min-h-dvh place-items-center overflow-hidden bg-bg px-5 py-12">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0"
          style={{ background: "radial-gradient(60% 45% at 50% 0%, color-mix(in oklab, var(--c-primary) 14%, transparent), transparent 70%)" }}
        />
        <div className="relative w-full max-w-md text-center">
          {brand ? (
            brand.logoUrl ? (
              <img src={brand.logoUrl} alt={brand.name} className="mx-auto mb-8 h-14 w-auto max-w-[220px] object-contain" />
            ) : (
              <p className="mb-8 text-3xl font-extrabold tracking-tight text-primary">{brand.name}</p>
            )
          ) : null}
          <div className="card p-8 shadow-sm">
            <span className="mx-auto grid size-14 place-items-center rounded-full bg-primary/10 text-primary">
              <Clock className="size-7" strokeWidth={1.8} />
            </span>
            <h1 className="mt-5 text-2xl font-extrabold text-balance">{t("store.unavailableTitle")}</h1>
            <p className="mt-2 leading-7 text-muted">{t("store.unavailableText")}</p>
            {brand && (whatsapp || brand.contact.phone) ? (
              <div className="mt-6 flex flex-wrap justify-center gap-2">
                {whatsapp ? (
                  <a
                    href={`https://wa.me/${whatsapp}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-11 items-center gap-2 rounded-full bg-primary px-5 text-sm font-bold text-on-primary"
                  >
                    <MessageCircle className="size-4" /> WhatsApp
                  </a>
                ) : null}
                {brand.contact.phone ? (
                  <a
                    href={`tel:${brand.contact.phone}`}
                    dir="ltr"
                    className="inline-flex h-11 items-center gap-2 rounded-full border border-line bg-surface px-5 text-sm font-bold"
                  >
                    <Phone className="size-4" /> {brand.contact.phone}
                  </a>
                ) : null}
              </div>
            ) : null}
          </div>
          {brand ? <SocialLinks contact={brand.contact} className="mt-6 justify-center" /> : null}
        </div>
      </main>
    </I18nContext.Provider>
  );
}
