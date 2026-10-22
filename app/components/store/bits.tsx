import { Banknote, Gift, Headphones, Heart, Minus, Plus, ShieldCheck, Sparkles, Star, Truck } from "lucide-react";
import { Link } from "react-router";
import { responsiveImage } from "~/lib/images";
import { pick, type Locale } from "~/lib/i18n";
import type { StoreSettings } from "~/lib/settings";
import type { ProductCard as ProductCardT, ProductOption } from "~/lib/types";
import { cn } from "~/lib/utils";

const ICONS = { cash: Banknote, truck: Truck, heart: Heart, shield: ShieldCheck, gift: Gift, star: Star, support: Headphones, sparkles: Sparkles };
export const FEATURE_ICONS = Object.keys(ICONS) as Array<keyof typeof ICONS>;

export function FeatureIcon({ name, className }: { name: string; className?: string }) {
  const Icon = ICONS[name as keyof typeof ICONS] ?? Sparkles;
  return <Icon className={className} aria-hidden />;
}

export function Price({
  price,
  compare,
  money,
  size = "md",
}: {
  price: number;
  compare?: number | null;
  money: (n: number) => string;
  size?: "sm" | "md" | "lg";
}) {
  const discount = compare && compare > price ? Math.round((1 - price / compare) * 100) : 0;
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
      <span className={cn("font-extrabold text-primary tabular", size === "lg" ? "text-3xl" : size === "sm" ? "text-sm" : "text-base")}>
        {money(price)}
      </span>
      {discount ? (
        <>
          <span className={cn("text-muted line-through tabular", size === "lg" ? "text-lg" : "text-xs")}>{money(compare!)}</span>
          {size === "lg" ? <span dir="ltr" className="rounded-full bg-primary px-2 py-0.5 text-xs font-bold text-on-primary">-{discount}%</span> : null}
        </>
      ) : null}
    </div>
  );
}

export function ProductCard({
  product,
  to,
  name,
  money,
  soldOutLabel,
  priority,
}: {
  product: ProductCardT;
  to: string;
  name: string;
  money: (n: number) => string;
  soldOutLabel: string;
  priority?: boolean;
}) {
  const discount = product.compare_price && product.compare_price > product.price ? Math.round((1 - product.price / product.compare_price) * 100) : 0;
  return (
    <Link to={to} prefetch="intent" className="group block">
      <div className="relative aspect-[4/5] overflow-hidden rounded-[var(--radius)] bg-line/40">
        {product.image ? (
          <>
            <img
              {...responsiveImage(product.image, "(min-width: 1024px) 270px, (min-width: 768px) 33vw, 50vw")}
              alt={name}
              loading={priority ? "eager" : "lazy"}
              fetchPriority={priority ? "high" : undefined}
              decoding="async"
              className="absolute inset-0 size-full object-cover transition duration-500 group-hover:scale-[1.03]"
            />
            {product.image2 ? (
              <img
                {...responsiveImage(product.image2, "(min-width: 1024px) 270px, (min-width: 768px) 33vw, 50vw")}
                alt=""
                loading="lazy"
                decoding="async"
                className="absolute inset-0 size-full object-cover opacity-0 transition duration-500 group-hover:opacity-100"
              />
            ) : null}
          </>
        ) : null}
        <div className="absolute top-2.5 flex flex-col gap-1 [inset-inline-start:0.625rem]">
          {discount ? <span dir="ltr" className="rounded-full bg-primary px-2 py-0.5 text-[11px] font-bold text-on-primary">-{discount}%</span> : null}
          {!product.in_stock ? <span className="rounded-full bg-black/70 px-2 py-0.5 text-[11px] font-bold text-white">{soldOutLabel}</span> : null}
        </div>
      </div>
      <div className="mt-3 px-0.5">
        <h3 className="line-clamp-2 text-sm leading-snug font-semibold">{name}</h3>
        <div className="mt-1.5">
          <Price price={product.price} compare={product.compare_price} money={money} size="sm" />
        </div>
      </div>
    </Link>
  );
}

export function QtyStepper({ value, onChange, min = 1, max = 99, size = "md" }: { value: number; onChange: (n: number) => void; min?: number; max?: number; size?: "sm" | "md" }) {
  const btn = cn("grid place-items-center transition hover:bg-black/5 disabled:opacity-30", size === "sm" ? "size-8" : "size-11");
  return (
    <div className="inline-flex items-center rounded-[calc(var(--radius)*0.7)] border border-line bg-surface">
      <button type="button" className={btn} onClick={() => onChange(Math.max(min, value - 1))} disabled={value <= min} aria-label="-">
        <Minus className="size-4" />
      </button>
      <span className={cn("text-center font-bold tabular", size === "sm" ? "w-7 text-sm" : "w-10")}>{value}</span>
      <button type="button" className={btn} onClick={() => onChange(Math.min(max, value + 1))} disabled={value >= max} aria-label="+">
        <Plus className="size-4" />
      </button>
    </div>
  );
}

/** One row of choice chips per product option. `selection[i]` is the chosen value id for option i. */
export function OptionPicker({
  options,
  selection,
  onChange,
  locale,
  isAvailable,
  missing,
}: {
  options: ProductOption[];
  selection: Array<string | undefined>;
  onChange: (next: Array<string | undefined>) => void;
  locale: Locale;
  isAvailable?: (optionIndex: number, valueId: string) => boolean;
  missing?: number | null;
}) {
  return (
    <div className="grid gap-5">
      {options.map((opt, i) => {
        const chosen = opt.values.find((v) => v.id === selection[i]);
        return (
          <div key={opt.id}>
            <p className={cn("mb-2 text-sm font-semibold", missing === i && "text-red-600")}>
              {pick(opt.name, locale)}
              {chosen ? <span className="ms-2 font-normal text-muted">{pick(chosen.label, locale)}</span> : null}
            </p>
            <div className="flex flex-wrap gap-2">
              {opt.values.map((v) => {
                const active = selection[i] === v.id;
                const available = isAvailable ? isAvailable(i, v.id) : true;
                return (
                  <button
                    key={v.id}
                    type="button"
                    disabled={!available}
                    onClick={() => {
                      const next = [...selection];
                      next[i] = v.id;
                      onChange(next);
                    }}
                    className={cn(
                      "flex min-h-11 min-w-11 items-center gap-2 rounded-[calc(var(--radius)*0.7)] border px-4 text-sm font-semibold transition",
                      active ? "border-primary bg-primary/8 text-primary ring-1 ring-primary" : "border-line bg-surface hover:border-fg/30",
                      !available && "cursor-not-allowed opacity-35 line-through",
                    )}
                  >
                    {v.color ? <span className="size-4 rounded-full ring-1 ring-black/10" style={{ background: v.color }} /> : null}
                    {pick(v.label, locale)}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function SocialLinks({ contact, className }: { contact: StoreSettings["contact"]; className?: string }) {
  const links = [
    contact.instagram && { href: contact.instagram, label: "Instagram", path: "M12 2.16c3.2 0 3.58.01 4.85.07 3.25.15 4.77 1.69 4.92 4.92.06 1.27.07 1.65.07 4.85s-.01 3.58-.07 4.85c-.15 3.23-1.66 4.77-4.92 4.92-1.27.06-1.64.07-4.85.07s-3.58-.01-4.85-.07c-3.26-.15-4.77-1.7-4.92-4.92C2.17 15.58 2.16 15.2 2.16 12s.01-3.58.07-4.85C2.38 3.92 3.9 2.38 7.15 2.23 8.42 2.17 8.8 2.16 12 2.16M12 0C8.74 0 8.33.01 7.05.07 2.7.27.27 2.69.07 7.05.01 8.33 0 8.74 0 12s.01 3.67.07 4.95c.2 4.36 2.62 6.78 6.98 6.98C8.33 23.99 8.74 24 12 24s3.67-.01 4.95-.07c4.35-.2 6.78-2.62 6.98-6.98.06-1.28.07-1.69.07-4.95s-.01-3.67-.07-4.95C23.73 2.7 21.31.27 16.95.07 15.67.01 15.26 0 12 0m0 5.84a6.16 6.16 0 1 0 0 12.32 6.16 6.16 0 0 0 0-12.32M12 16a4 4 0 1 1 0-8 4 4 0 0 1 0 8m6.4-11.85a1.44 1.44 0 1 0 0 2.88 1.44 1.44 0 0 0 0-2.88" },
    contact.facebook && { href: contact.facebook, label: "Facebook", path: "M24 12.07C24 5.41 18.63 0 12 0S0 5.4 0 12.07C0 18.1 4.39 23.1 10.13 24v-8.44H7.08v-3.49h3.04V9.41c0-3.02 1.8-4.7 4.54-4.7 1.31 0 2.68.24 2.68.24v2.97h-1.5c-1.5 0-1.96.93-1.96 1.89v2.26h3.32l-.53 3.5h-2.8V24C19.62 23.1 24 18.1 24 12.07" },
    contact.tiktok && { href: contact.tiktok, label: "TikTok", path: "M12.53.02C13.84 0 15.14.01 16.44 0c.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.57-.26-1.1-.59-1.62-.93-.01 2.92.01 5.84-.02 8.75-.08 1.4-.54 2.79-1.35 3.94-1.31 1.92-3.58 3.17-5.91 3.21-1.43.08-2.86-.31-4.08-1.03-2.02-1.19-3.44-3.37-3.65-5.71-.02-.5-.03-1-.01-1.49.18-1.9 1.12-3.72 2.58-4.96 1.66-1.44 3.98-2.13 6.15-1.72.02 1.48-.04 2.96-.04 4.44-.99-.32-2.15-.23-3.02.37-.63.41-1.11 1.04-1.36 1.75-.21.51-.15 1.07-.14 1.61.24 1.64 1.82 3.02 3.5 2.87 1.12-.01 2.19-.66 2.77-1.61.19-.33.4-.67.41-1.06.1-1.79.06-3.57.07-5.36.01-4.03-.01-8.05.02-12.07" },
  ].filter(Boolean) as Array<{ href: string; label: string; path: string }>;
  if (!links.length) return null;
  return (
    <div className={cn("flex gap-2", className)}>
      {links.map((l) => (
        <a
          key={l.label}
          href={l.href}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={l.label}
          className="grid size-9 place-items-center rounded-full border border-line text-muted transition hover:border-primary hover:text-primary"
        >
          <svg viewBox="0 0 24 24" className="size-4" fill="currentColor" aria-hidden>
            <path d={l.path} />
          </svg>
        </a>
      ))}
    </div>
  );
}
