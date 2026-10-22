import { Banknote, RotateCcw, Truck } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { OptionPicker, Price, QtyStepper } from "~/components/store/bits";
import { storeFromMatches, storeMeta } from "~/components/store/meta";
import { toast } from "~/components/ui";
import { cart, track, trackEvents, useTrackView } from "~/lib/client";
import { pick } from "~/lib/i18n";
import { toMajor } from "~/lib/money";
import { getProductBySlug } from "~/lib/server/catalog.server";
import { envOf } from "~/lib/server/db.server";
import { thumbUrl } from "~/lib/images";
import { useStore } from "~/lib/store";
import type { PublicProduct } from "~/lib/types";
import { cn } from "~/lib/utils";
import type { Route } from "./+types/product";

export async function loader({ params, context }: Route.LoaderArgs) {
  const product = await getProductBySlug(envOf(context), params.slug);
  if (!product) throw new Response("Not found", { status: 404 });
  return { product };
}

export const meta: Route.MetaFunction = ({ matches, data }) => {
  const store = storeFromMatches(matches);
  if (!data || !store) return storeMeta(matches);
  const { product } = data;
  return storeMeta(matches, {
    title: pick(product.name, store.locale, store.settings.defaultLocale),
    description: pick(product.description, store.locale, store.settings.defaultLocale).slice(0, 180),
    image: product.images[0],
  });
};

/** Helpers for option / variant availability. */
function useVariants(product: PublicProduct) {
  return useMemo(() => {
    const active = product.variants.filter((v) => v.is_active && (!product.track_stock || v.stock > 0));
    const hasRows = product.variants.length > 0;
    return {
      find: (selection: Array<string | undefined>) => product.variants.find((v) => v.combo === selection.join("|")),
      isAvailable: (i: number, valueId: string) => !hasRows || active.some((v) => v.combo.split("|")[i] === valueId),
    };
  }, [product]);
}

export default function ProductPage({ loaderData }: Route.ComponentProps) {
  const { product } = loaderData;
  const { t, tr, money, href, locale, settings } = useStore();
  const navigate = useNavigate();
  const variants = useVariants(product);
  const [selection, setSelection] = useState<Array<string | undefined>>(() =>
    product.options.map((o) => (o.values.length === 1 ? o.values[0].id : undefined)),
  );
  const [qty, setQty] = useState(1);
  const [imageIndex, setImageIndex] = useState(0);
  const gallery = useRef<HTMLDivElement>(null);
  const goTo = (i: number) => {
    const el = gallery.current;
    if (!el) return;
    // scrollLeft is negative in RTL for scroll containers
    const dir = getComputedStyle(el).direction === "rtl" ? -1 : 1;
    el.scrollTo({ left: dir * i * el.clientWidth, behavior: "smooth" });
    setImageIndex(i);
  };
  const [missing, setMissing] = useState<number | null>(null);
  useTrackView(["store", `product:${product.id}`]);

  const complete = selection.every(Boolean);
  const variant = complete ? variants.find(selection) : undefined;
  const price = variant?.price ?? product.price;
  const name = tr(product.name);
  const outOfStock = product.track_stock && (variant ? variant.stock <= 0 : product.variants.length === 0 && product.stock <= 0);
  const unavailable = outOfStock || (variant && !variant.is_active);

  useEffect(() => {
    track("ViewContent", { contentIds: [product.id], contentName: name, value: toMajor(product.price), currency: settings.currency });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [product.id]);

  const addToCart = () => {
    const firstMissing = selection.findIndex((s) => !s);
    if (firstMissing >= 0) {
      setMissing(firstMissing);
      toast.error(t("store.chooseOption", { option: pick(product.options[firstMissing].name, locale) }));
      return false;
    }
    setMissing(null);
    const label =
      product.options
        .map((o, i) => `${pick(o.name, locale)}: ${pick(o.values.find((v) => v.id === selection[i])?.label, locale)}`)
        .join(" | ") || null;
    cart.add({
      productId: product.id,
      variantId: variant?.id ?? null,
      selection: selection as string[],
      quantity: qty,
      name,
      variantLabel: label,
      price,
      image: product.images[0] ?? null,
      slug: product.slug,
    });
    trackEvents([
      { scope: "store", type: "add_to_cart" },
      { scope: `product:${product.id}`, type: "add_to_cart" },
    ]);
    track("AddToCart", { contentIds: [product.id], contentName: name, value: toMajor(price * qty), currency: settings.currency, quantity: qty });
    return true;
  };

  const images = product.images.length ? product.images : [null];

  return (
    <div className="mx-auto max-w-6xl px-4 pt-6 pb-28 md:pt-10 md:pb-10">
      <div className="grid gap-8 md:grid-cols-2 md:gap-12">
        {/* gallery: rounded frame, whole image over a soft blurred copy, thumbnails below */}
        <div className="md:sticky md:top-24 md:self-start">
          <div className="card relative overflow-hidden">
            <div
              ref={gallery}
              className="flex snap-x snap-mandatory overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
              onScroll={(e) => {
                const el = e.currentTarget;
                setImageIndex(Math.round(Math.abs(el.scrollLeft) / el.clientWidth));
              }}
            >
              {images.map((src, i) => (
                <div key={i} className="relative grid aspect-[3/4] w-full shrink-0 snap-center place-items-center overflow-hidden bg-bg md:max-h-[calc(100dvh-8rem)]">
                  {src ? (
                    <>
                      <img src={thumbUrl(src)!} alt="" aria-hidden className="absolute inset-0 size-full scale-110 object-cover opacity-50 blur-2xl" />
                      <img
                        src={src}
                        alt={name}
                        className="relative z-10 max-h-full w-full object-contain"
                        fetchPriority={i === 0 ? "high" : undefined}
                        loading={i === 0 ? "eager" : "lazy"}
                        decoding="async"
                      />
                    </>
                  ) : null}
                </div>
              ))}
            </div>
            {images.length > 1 ? (
              <span className="absolute bottom-3 z-20 rounded-full bg-black/55 px-2.5 py-0.5 text-xs font-semibold text-white tabular [inset-inline-end:0.75rem]">
                {imageIndex + 1} / {images.length}
              </span>
            ) : null}
          </div>
          {product.images.length > 1 ? (
            <div className="mt-3 grid grid-cols-5 gap-2">
              {product.images.map((src, i) => (
                <button
                  key={src}
                  type="button"
                  onClick={() => goTo(i)}
                  aria-label={`${i + 1}`}
                  className={cn(
                    "aspect-square overflow-hidden rounded-[calc(var(--radius)*0.7)] border-2 transition",
                    i === imageIndex ? "border-primary" : "border-transparent opacity-70 hover:opacity-100",
                  )}
                >
                  <img src={thumbUrl(src)!} alt="" className="size-full object-cover" loading="lazy" />
                </button>
              ))}
            </div>
          ) : null}
        </div>

        {/* details */}
        <div>
          <h1 className="text-2xl leading-snug font-extrabold md:text-3xl">{name}</h1>
          <div className="mt-3">
            <Price price={price} compare={product.compare_price} money={money} size="lg" />
          </div>

          {product.options.length ? (
            <div className="mt-7">
              <OptionPicker
                options={product.options}
                selection={selection}
                onChange={(s) => {
                  setSelection(s);
                  setMissing(null);
                }}
                locale={locale}
                isAvailable={variants.isAvailable}
                missing={missing}
              />
            </div>
          ) : null}

          <div className="mt-7 flex flex-wrap items-center gap-3">
            <QtyStepper value={qty} onChange={setQty} />
            {unavailable ? <span className="text-sm font-semibold text-red-600">{t("store.soldOut")}</span> : null}
          </div>

          <div className="mt-5 hidden gap-3 md:flex">
            <BuyButtons
              disabled={!!unavailable}
              onAdd={() => addToCart() && toast.success(t("store.addedToCart"))}
              onBuy={() => addToCart() && navigate(href("/checkout"))}
            />
          </div>

          <ul className="mt-8 grid gap-3 rounded-[var(--radius)] border border-line bg-surface p-4 text-sm">
            <li className="flex items-center gap-3">
              <Banknote className="size-5 text-primary" /> {t("store.cod")}
            </li>
            <li className="flex items-center gap-3">
              <Truck className="size-5 text-primary" /> {t("store.deliveryAll")}
            </li>
            <li className="flex items-center gap-3">
              <RotateCcw className="size-5 text-primary" /> {t("store.checkBeforePay")}
            </li>
          </ul>

          {tr(product.description) ? (
            <div className="mt-8">
              <h2 className="mb-3 text-lg font-bold">{t("store.description")}</h2>
              <div className="leading-8 whitespace-pre-line text-fg/85">{tr(product.description)}</div>
            </div>
          ) : null}
        </div>
      </div>

      {/* mobile sticky buy bar */}
      <div className="fixed inset-x-0 bottom-0 z-30 flex gap-2 border-t border-line bg-surface/95 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur md:hidden">
        <BuyButtons
          disabled={!!unavailable}
          onAdd={() => addToCart() && toast.success(t("store.addedToCart"))}
          onBuy={() => addToCart() && navigate(href("/checkout"))}
        />
      </div>

      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify({
            "@context": "https://schema.org",
            "@type": "Product",
            name,
            image: product.images,
            sku: product.sku ?? undefined,
            offers: {
              "@type": "Offer",
              price: toMajor(price),
              priceCurrency: settings.currency,
              availability: unavailable ? "https://schema.org/OutOfStock" : "https://schema.org/InStock",
            },
          }).replace(/</g, "\\u003c"),
        }}
      />
    </div>
  );
}

function BuyButtons({ disabled, onAdd, onBuy }: { disabled: boolean; onAdd: () => void; onBuy: () => void }) {
  const { t } = useStore();
  return (
    <>
      <button
        type="button"
        disabled={disabled}
        onClick={onAdd}
        className="h-12 flex-1 rounded-[calc(var(--radius)*0.7)] border border-fg/15 bg-surface px-4 font-bold transition hover:border-fg/40 disabled:opacity-40"
      >
        {t("store.addToCart")}
      </button>
      <button
        type="button"
        disabled={disabled}
        onClick={onBuy}
        className="h-12 flex-[1.4] rounded-[calc(var(--radius)*0.7)] bg-primary px-4 font-bold text-on-primary shadow-sm transition hover:brightness-110 disabled:opacity-40"
      >
        {t("store.buyNow")}
      </button>
    </>
  );
}
