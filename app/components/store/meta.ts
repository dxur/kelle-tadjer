import type { MetaDescriptor } from "react-router";
import { pick } from "~/lib/i18n";
import type { StoreData } from "~/lib/store";

type Match = { id: string; loaderData?: unknown; data?: unknown } | undefined;

export function storeFromMatches(matches: Match[]): StoreData | null {
  const m = matches.find((x) => x?.id === "routes/store/layout");
  const d = (m?.loaderData ?? m?.data) as StoreData | undefined;
  return d?.kind === "store" ? d : null;
}

/** Standard SEO tags for storefront pages. */
export function storeMeta(
  matches: Match[],
  opts: { title?: string; description?: string; image?: string | null; noindex?: boolean } = {},
): MetaDescriptor[] {
  const store = storeFromMatches(matches);
  if (!store) return [];
  const { settings, locale } = store;
  const name = pick(settings.name, locale, settings.defaultLocale);
  const title = opts.title ? `${opts.title} | ${name}` : name;
  const description = opts.description || pick(settings.tagline, locale) || pick(settings.hero.subtitle, locale);
  const tags: MetaDescriptor[] = [
    { title },
    { name: "description", content: description.slice(0, 180) },
    { property: "og:title", content: title },
    { property: "og:description", content: description.slice(0, 180) },
    { property: "og:type", content: "website" },
    { property: "og:site_name", content: name },
    { name: "theme-color", content: settings.theme.primary },
  ];
  const image = opts.image ?? settings.hero.imageUrl ?? settings.logoUrl;
  if (image) tags.push({ property: "og:image", content: image }, { name: "twitter:card", content: "summary_large_image" });
  if (opts.noindex) tags.push({ name: "robots", content: "noindex" });
  return tags;
}
