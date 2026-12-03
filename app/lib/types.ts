import type { Locale, Localized } from "./i18n";
import type { Theme } from "./settings";
import { BUILTIN_STATUSES, ORDER_STAGES, type OrderStage } from "./order-status";

// ───────── Catalog ─────────
export type OptionValue = { id: string; label: Localized; color?: string };
export type ProductOption = { id: string; name: Localized; values: OptionValue[] };

export type Variant = {
  id: string;
  combo: string; // option value ids joined by "|"
  sku: string | null;
  price: number | null;
  cost_price: number | null;
  stock: number;
  is_active: boolean;
};

export type Category = {
  id: string;
  slug: string;
  name: Localized;
  image_url: string | null;
  sort_order: number;
  is_active: boolean;
};

/** Public product shape (no cost price). */
export type PublicProduct = {
  id: string;
  slug: string;
  sku: string | null;
  category_id: string | null;
  name: Localized;
  description: Localized;
  price: number;
  compare_price: number | null;
  options: ProductOption[];
  variants: Array<Omit<Variant, "cost_price">>;
  track_stock: boolean;
  stock: number;
  is_featured: boolean;
  images: string[];
};

export type ProductCard = Pick<
  PublicProduct,
  "id" | "slug" | "name" | "price" | "compare_price" | "category_id" | "is_featured"
> & { image: string | null; image2: string | null; in_stock: boolean };

export type Region = {
  id: string;
  code: string | null;
  name: Localized;
  home_price: number;
  desk_price: number;
  home_enabled: boolean;
  desk_enabled: boolean;
  is_active: boolean;
  sort_order: number;
};

// ───────── Orders ─────────
/** Lifecycle stage of an order (`orders.status`). Team-defined statuses live in lib/order-status.ts. */
export const ORDER_STATUSES = ORDER_STAGES;
export type OrderStatus = OrderStage;
export type ShippingType = "home" | "desk";

/** Tone of each built-in status. Team statuses carry their own tone (StatusDef.tone). */
export const STATUS_TONE: Record<string, string> = Object.fromEntries(BUILTIN_STATUSES.map((s) => [s.key, s.tone]));

export type CartLine = {
  productId: string;
  variantId: string | null;
  /** Option value ids chosen, in option order (used when product has options but no stored variant row). */
  selection: string[];
  quantity: number;
  // Display snapshot only — prices are always recomputed on the server.
  name: string;
  variantLabel: string | null;
  price: number;
  image: string | null;
  slug: string;
};

// ───────── Landing pages ─────────
export type Offer = { qty: number; price: number; label: string; badge?: string };

export type Block =
  | { id: string; type: "hero"; title: string; subtitle: string; imageUrl: string; ctaLabel: string }
  | { id: string; type: "image"; url: string; alt: string }
  | { id: string; type: "gallery"; images: string[] }
  | { id: string; type: "text"; title: string; body: string; align: "start" | "center" }
  | { id: string; type: "features"; title: string; items: Array<{ icon: string; title: string; text: string }> }
  | {
      id: string;
      type: "reviews";
      title: string;
      items: Array<{ name: string; text: string; rating: number; imageUrl?: string }>;
    }
  | { id: string; type: "faq"; title: string; items: Array<{ q: string; a: string }> }
  | { id: string; type: "countdown"; title: string; minutes: number }
  | { id: string; type: "video"; url: string }
  | {
      id: string;
      type: "order_form";
      title: string;
      buttonLabel: string;
      offers: Offer[];
      showOptions: boolean;
      thankYou: string;
    }
  | { id: string; type: "cta"; label: string; sticky: boolean }
  | { id: string; type: "html"; html: string }
  | { id: string; type: "spacer"; size: number };

export type BlockType = Block["type"];

export type PageTheme = Partial<Theme> & { maxWidth?: number };
export type PageSeo = { title?: string; description?: string; imageUrl?: string; faviconUrl?: string };
export type PageTracking = { useStorePixels?: boolean; metaPixelId?: string; tiktokPixelId?: string };

export type LandingPage = {
  id: string;
  slug: string;
  title: string;
  locale: Locale;
  status: "draft" | "published" | "archived";
  hostname: string | null;
  product_id: string | null;
  theme: PageTheme;
  blocks: Block[];
  seo: PageSeo;
  tracking: PageTracking;
  created_at: number;
  updated_at: number;
};
