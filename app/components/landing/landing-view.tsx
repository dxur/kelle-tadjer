import { ChevronDown, Star } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { FeatureIcon, OptionPicker, QtyStepper } from "~/components/store/bits";
import { Carousel } from "~/components/store/carousel";
import { CustomerFields, emptyCustomer, shippingPrice, useOrderSubmit, validateCustomer, type FieldErrors } from "~/components/store/order-form";
import { Button } from "~/components/ui";
import { track, trackEvents, usePixels, useTrackView } from "~/lib/client";
import { I18nContext, makeI18n, pick, useI18n, type MessageKey } from "~/lib/i18n";
import { formatMoney, toMajor } from "~/lib/money";
import type { LandingData } from "~/lib/server/landing.server";
import { DEFAULT_THEME, fontHref, themeCss } from "~/lib/settings";
import type { Block, LandingPage } from "~/lib/types";
import { responsiveImage, thumbUrl } from "~/lib/images";
import { cn } from "~/lib/utils";

type Ctx = LandingData & { money: (n: number) => string };

export function LandingView({ data, page: pageOverride }: { data: LandingData; page?: LandingPage }) {
  const page = pageOverride ?? data.page;
  const i18n = makeI18n(page.locale);
  const theme = { ...DEFAULT_THEME, ...page.theme };
  const maxWidth = page.theme.maxWidth ?? 560;
  const ctx: Ctx = { ...data, page, money: (n) => formatMoney(n, data.currency, page.locale) };

  usePixels(data.preview ? {} : data.pixels);
  useTrackView(data.preview ? [] : [`page:${page.id}`]);

  const sticky = page.blocks.find((b): b is Extract<Block, { type: "cta" }> => b.type === "cta" && b.sticky);

  return (
    <I18nContext.Provider value={i18n}>
      <link rel="stylesheet" href={fontHref(theme.font)} precedence="default" />
      <style dangerouslySetInnerHTML={{ __html: themeCss(theme) }} />
      {page.seo.faviconUrl ? <link rel="icon" href={thumbUrl(page.seo.faviconUrl)!} /> : null}
      <div className={cn("mx-auto min-h-dvh bg-bg", sticky && "pb-24")} style={{ maxWidth }}>
        {data.preview ? (
          <div className="sticky top-0 z-50 bg-amber-400 px-3 py-1.5 text-center text-xs font-bold text-black">{i18n.t("landing.previewBanner")}</div>
        ) : null}
        {page.blocks.map((b) => (
          <BlockView key={b.id} block={b} ctx={ctx} />
        ))}
      </div>
      {sticky ? (
        <div className="fixed inset-x-0 bottom-0 z-40 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <div className="mx-auto" style={{ maxWidth: maxWidth - 24 }}>
            <a
              href="#order"
              className="flex h-14 animate-pulse items-center justify-center rounded-[var(--radius)] bg-primary text-lg font-extrabold text-on-primary shadow-xl [animation-duration:2.5s]"
            >
              {sticky.label}
            </a>
          </div>
        </div>
      ) : null}
    </I18nContext.Provider>
  );
}

function BlockView({ block: b, ctx }: { block: Block; ctx: Ctx }) {
  switch (b.type) {
    case "hero":
      return (
        <section className="text-center">
          {b.imageUrl ? <img src={b.imageUrl} alt="" className="w-full" fetchPriority="high" /> : null}
          {b.title || b.subtitle || b.ctaLabel ? (
            <div className="grid gap-3 px-5 py-6">
              {b.title ? <h1 className="text-3xl leading-tight font-extrabold text-balance">{b.title}</h1> : null}
              {b.subtitle ? <p className="text-lg text-muted">{b.subtitle}</p> : null}
              {b.ctaLabel ? (
                <a href="#order" className="mx-auto mt-2 inline-flex rounded-full bg-primary px-8 py-3.5 font-bold text-on-primary shadow-md">
                  {b.ctaLabel}
                </a>
              ) : null}
            </div>
          ) : null}
        </section>
      );
    case "image":
      return b.url ? <img {...responsiveImage(b.url, "(min-width: 640px) 560px, 100vw")} alt={b.alt} loading="lazy" decoding="async" className="block w-full" /> : null;
    case "gallery":
      return <Gallery images={b.images} />;
    case "text":
      return (
        <section className={cn("px-5 py-6", b.align === "center" && "text-center")}>
          {b.title ? <h2 className="mb-3 text-2xl font-extrabold">{b.title}</h2> : null}
          {b.body ? <div className="leading-8 whitespace-pre-line">{b.body}</div> : null}
        </section>
      );
    case "features":
      return (
        <section className="px-5 py-6">
          {b.title ? <h2 className="mb-4 text-center text-2xl font-extrabold">{b.title}</h2> : null}
          <div className="grid gap-3">
            {b.items.map((it, i) => (
              <div key={i} className="card flex items-center gap-4 p-4">
                <span className="grid size-11 shrink-0 place-items-center rounded-full bg-primary/10 text-primary">
                  <FeatureIcon name={it.icon} className="size-5.5" />
                </span>
                <div>
                  <p className="font-bold">{it.title}</p>
                  {it.text ? <p className="text-sm text-muted">{it.text}</p> : null}
                </div>
              </div>
            ))}
          </div>
        </section>
      );
    case "reviews":
      return (
        <section className="px-5 py-6">
          {b.title ? <h2 className="mb-4 text-center text-2xl font-extrabold">{b.title}</h2> : null}
          <div className="grid gap-3">
            {b.items.map((r, i) => (
              <figure key={i} className="card p-4">
                <div className="flex items-center gap-3">
                  {r.imageUrl ? <img src={r.imageUrl} alt="" className="size-10 rounded-full object-cover" loading="lazy" /> : null}
                  <div>
                    <figcaption className="text-sm font-bold">{r.name}</figcaption>
                    <div className="flex text-amber-400">
                      {Array.from({ length: 5 }, (_, k) => (
                        <Star key={k} className={cn("size-3.5", k < r.rating ? "fill-current" : "opacity-30")} />
                      ))}
                    </div>
                  </div>
                </div>
                <blockquote className="mt-3 text-sm leading-7">{r.text}</blockquote>
              </figure>
            ))}
          </div>
        </section>
      );
    case "faq":
      return (
        <section className="px-5 py-6">
          {b.title ? <h2 className="mb-4 text-center text-2xl font-extrabold">{b.title}</h2> : null}
          <div className="card divide-y divide-line">
            {b.items.map((f, i) => (
              <details key={i} className="group p-4">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-3 font-semibold">
                  {f.q}
                  <ChevronDown className="size-4 shrink-0 transition group-open:rotate-180" />
                </summary>
                <p className="mt-2 text-sm leading-7 whitespace-pre-line text-muted">{f.a}</p>
              </details>
            ))}
          </div>
        </section>
      );
    case "countdown":
      return <Countdown block={b} pageId={ctx.page.id} />;
    case "video":
      return <Video url={b.url} />;
    case "order_form":
      return <LandingOrderForm block={b} ctx={ctx} />;
    case "cta":
      return b.sticky ? null : (
        <div className="px-5 py-4">
          <a href="#order" className="flex h-14 items-center justify-center rounded-[var(--radius)] bg-primary text-lg font-extrabold text-on-primary shadow-md">
            {b.label}
          </a>
        </div>
      );
    case "html":
      return <div dangerouslySetInnerHTML={{ __html: b.html }} />;
    case "spacer":
      return <div style={{ height: b.size }} />;
  }
}

function Gallery({ images }: { images: string[] }) {
  if (!images.length) return null;
  return (
    <section className="py-2">
      <Carousel count={images.length}>
        {images.map((src, k) => (
          <img
            key={k}
            {...responsiveImage(src, "(min-width: 640px) 560px, 100vw")}
            alt=""
            loading={k === 0 ? "eager" : "lazy"}
            draggable={false}
            className="aspect-square object-cover"
          />
        ))}
      </Carousel>
    </section>
  );
}

function Video({ url }: { url: string }) {
  const yt = url.match(/(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([\w-]{11})/);
  if (yt) {
    return (
      <div className="aspect-video w-full">
        <iframe
          src={`https://www.youtube-nocookie.com/embed/${yt[1]}`}
          title="video"
          loading="lazy"
          allow="accelerometer; encrypted-media; picture-in-picture"
          allowFullScreen
          className="size-full"
        />
      </div>
    );
  }
  if (!url) return null;
  return <video src={url} controls playsInline preload="metadata" className="w-full" />;
}

/** Evergreen per-visitor countdown (restarts after it ends). */
function Countdown({ block, pageId }: { block: Extract<Block, { type: "countdown" }>; pageId: string }) {
  const { t } = useI18n();
  const [left, setLeft] = useState<number | null>(null);
  useEffect(() => {
    const key = `kelle_cd_${pageId}_${block.id}`;
    const duration = Math.max(1, block.minutes) * 60_000;
    let end = 0;
    try {
      end = Number(localStorage.getItem(key)) || 0;
    } catch {
      /* ignore */
    }
    if (end < Date.now()) {
      end = Date.now() + duration;
      try {
        localStorage.setItem(key, String(end));
      } catch {
        /* ignore */
      }
    }
    const tick = () => setLeft(Math.max(0, end - Date.now()));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [pageId, block.id, block.minutes]);
  const pad = (n: number) => String(n).padStart(2, "0");
  const parts =
    left == null
      ? ["--", "--", "--"]
      : [Math.floor(left / 3_600_000), Math.floor((left % 3_600_000) / 60_000), Math.floor((left % 60_000) / 1000)].map(pad);
  return (
    <section className="px-5 py-5 text-center">
      {block.title ? <p className="mb-3 font-bold">{block.title}</p> : null}
      <div className="flex justify-center gap-2" dir="ltr">
        {parts.map((p, i) => (
          <div key={i} className="grid w-18 rounded-[var(--radius)] bg-fg py-2 text-surface">
            <span className="text-2xl font-extrabold tabular">{p}</span>
            <span className="text-[10px] opacity-70">{t((["landing.hours", "landing.minutes", "landing.seconds"] as const)[i])}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

function LandingOrderForm({ block, ctx }: { block: Extract<Block, { type: "order_form" }>; ctx: Ctx }) {
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const { product, regions, checkout, page, money, preview } = ctx;
  const [customer, setCustomer] = useState(emptyCustomer);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [offerIndex, setOfferIndex] = useState(0);
  const [qty, setQty] = useState(1);
  const [selection, setSelection] = useState<Array<string | undefined>>(() =>
    (product?.options ?? []).map((o) => (o.values.length === 1 ? o.values[0].id : undefined)),
  );
  const [missing, setMissing] = useState<number | null>(null);
  const { submit, result, busy, eventId } = useOrderSubmit(`/p/${page.slug}`);

  const offers = block.offers;
  const variant = useMemo(
    () => (product && selection.every(Boolean) ? product.variants.find((v) => v.combo === selection.join("|")) : undefined),
    [product, selection],
  );
  const unit = variant?.price ?? product?.price ?? 0;
  const subtotal = offers.length ? (offers[offerIndex]?.price ?? 0) : unit * qty;
  const quantity = offers.length ? (offers[offerIndex]?.qty ?? 1) : qty;
  const region = regions.find((r) => r.id === customer.regionId);
  const ship = shippingPrice(region, customer.shippingType);
  const total = subtotal + (ship ?? 0);

  useEffect(() => {
    if (!result) return;
    if (result.ok) {
      track("Purchase", { value: toMajor(result.total), currency: result.currency, contentIds: product ? [product.id] : [], quantity }, eventId ?? undefined);
      navigate(`/p/${page.slug}/thanks?o=${result.orderId}`);
    } else if (result.field) {
      setErrors({ [result.field]: t(`order.error.${result.error}` as MessageKey) });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result]);

  if (!product) {
    return (
      <section id="order" className="px-5 py-6">
        <p className="card p-4 text-center text-sm text-muted">{t("landing.noProduct")}</p>
      </section>
    );
  }

  const onSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (preview) return;
    const firstMissing = block.showOptions ? selection.findIndex((s) => !s) : -1;
    if (firstMissing >= 0) {
      setMissing(firstMissing);
      return;
    }
    const errs = validateCustomer(customer, checkout, t);
    setErrors(errs);
    if (Object.keys(errs).length) return;
    track("InitiateCheckout", { value: toMajor(subtotal), currency: ctx.currency, contentIds: [product.id], quantity });
    submit(e.currentTarget, {
      ...customer,
      items: [{ productId: product.id, variantId: variant?.id ?? null, selection: block.showOptions ? selection : [], quantity }],
      offerIndex: offers.length ? offerIndex : null,
    });
  };

  const serverError = result && !result.ok && !result.field ? t(`order.error.${result.error}` as MessageKey) : null;

  return (
    <section id="order" className="scroll-mt-4 px-4 py-6">
      <form
        onSubmit={onSubmit}
        onFocusCapture={() => !preview && trackEvents([{ scope: `page:${page.id}`, type: "checkout" }])}
        noValidate
        className="card grid gap-5 p-4 shadow-sm ring-2 ring-primary/20"
      >
        {block.title ? <h2 className="text-center text-xl font-extrabold">{block.title}</h2> : null}

        {block.showOptions && product.options.length ? (
          <OptionPicker options={product.options} selection={selection} onChange={setSelection} locale={locale} missing={missing} />
        ) : null}

        {offers.length ? (
          <div className="grid gap-2" role="radiogroup">
            {offers.map((o, i) => (
              <label
                key={i}
                className={cn(
                  "relative flex cursor-pointer items-center gap-3 rounded-[calc(var(--radius)*0.7)] border p-3.5 transition",
                  i === offerIndex ? "border-primary bg-primary/6 ring-1 ring-primary" : "border-line bg-surface",
                )}
              >
                <input type="radio" name="offer" className="size-4 accent-[var(--c-primary)]" checked={i === offerIndex} onChange={() => setOfferIndex(i)} />
                <span className="flex-1 font-semibold">{o.label || t("landing.pieces", { count: o.qty })}</span>
                <span className="font-extrabold text-primary tabular">{money(o.price)}</span>
                {o.badge ? (
                  <span className="absolute -top-2.5 rounded-full bg-primary px-2 py-0.5 text-[11px] font-bold text-on-primary [inset-inline-end:0.75rem]">
                    {o.badge}
                  </span>
                ) : null}
              </label>
            ))}
          </div>
        ) : (
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium">{t("landing.quantity")}</span>
            <QtyStepper value={qty} onChange={setQty} />
          </div>
        )}

        <CustomerFields value={customer} onChange={setCustomer} regions={regions} rules={checkout} errors={errors} money={money} locale={locale} />

        <dl className="grid gap-1.5 rounded-[calc(var(--radius)*0.7)] bg-bg p-3 text-sm">
          <div className="flex justify-between">
            <dt className="text-muted">
              {pick(product.name, locale)} × {quantity}
            </dt>
            <dd className="tabular">{money(subtotal)}</dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-muted">{t("order.shipping")}</dt>
            <dd className="tabular">{ship == null ? "—" : ship === 0 ? t("order.free") : money(ship)}</dd>
          </div>
          <div className="flex justify-between border-t border-line pt-2 text-base font-extrabold">
            <dt>{t("order.total")}</dt>
            <dd className="text-primary tabular">{money(total)}</dd>
          </div>
        </dl>

        {serverError ? <p className="rounded-lg bg-red-50 p-3 text-sm font-medium text-red-700">{serverError}</p> : null}
        <Button type="submit" size="lg" loading={busy} disabled={preview} className="h-14 w-full text-lg">
          {block.buttonLabel || t("order.confirm")}
        </Button>
        <p className="text-center text-xs text-muted">{t("order.codNote")}</p>
      </form>
    </section>
  );
}
