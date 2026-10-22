import type { LandingPage } from "../types";
import { getProductById, getRegions } from "./catalog.server";
import type { AppEnv } from "./db.server";
import { resolvePixels, turnstileSiteKey } from "./integrations.server";
import { getPublishedPage } from "./pages.server";
import { getSettings } from "./settings.server";

export async function loadLanding(env: AppEnv, slug: string, preview?: LandingPage) {
  const [settings, page, regions] = await Promise.all([
    getSettings(env),
    preview ? Promise.resolve(preview) : getPublishedPage(env, slug),
    getRegions(env),
  ]);
  if (!page) throw new Response("Not found", { status: 404 });
  const product = page.product_id ? await getProductById(env, page.product_id) : null;
  return {
    kind: "landing" as const,
    htmlLocale: page.locale,
    page,
    product,
    regions,
    preview: Boolean(preview),
    pixels: resolvePixels(settings, page),
    currency: settings.currency,
    checkout: {
      requireCommune: settings.checkout.requireCommune,
      requireAddressForHome: settings.checkout.requireAddressForHome,
      showNotes: settings.checkout.showNotes,
      turnstileSiteKey: turnstileSiteKey(env),
    },
  };
}

export type LandingData = Awaited<ReturnType<typeof loadLanding>>;
