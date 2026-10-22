import { useState } from "react";
import { Link } from "react-router";
import { FeatureIcon, ProductCard } from "~/components/store/bits";
import { storeMeta } from "~/components/store/meta";
import { useTrackView } from "~/lib/client";
import { getCatalog } from "~/lib/server/catalog.server";
import { envOf } from "~/lib/server/db.server";
import { thumbUrl } from "~/lib/images";
import { useStore } from "~/lib/store";
import type { ProductCard as ProductCardT } from "~/lib/types";
import type { Route } from "./+types/home";

export async function loader({ context }: Route.LoaderArgs) {
  const { products } = await getCatalog(envOf(context));
  return { products };
}

export const meta: Route.MetaFunction = ({ matches }) => storeMeta(matches);

export default function Home({ loaderData }: Route.ComponentProps) {
  const { settings, categories, href, tr, t, storeName } = useStore();
  const { products } = loaderData;
  const featured = products.filter((p) => p.is_featured);
  useTrackView(["store"]);

  const title = tr(settings.hero.title) || storeName;
  const subtitle = tr(settings.hero.subtitle);
  const cta = tr(settings.hero.cta) || t("store.shopNow");

  return (
    <>
      {/* hero */}
      {settings.hero.imageUrl ? (
        <section className="relative isolate overflow-hidden">
          <img src={settings.hero.imageUrl} alt="" className="absolute inset-0 -z-10 size-full object-cover" fetchPriority="high" />
          <div className="absolute inset-0 -z-10 bg-gradient-to-t from-black/60 via-black/25 to-transparent" />
          <div className="mx-auto flex min-h-[58vh] max-w-6xl flex-col items-center justify-end gap-4 px-4 pt-24 pb-14 text-center text-white md:min-h-[70vh]">
            <h1 className="max-w-2xl text-4xl leading-tight font-extrabold text-balance md:text-6xl">{title}</h1>
            {subtitle ? <p className="max-w-xl text-base text-white/85 md:text-lg">{subtitle}</p> : null}
            <a href="#products" className="mt-2 rounded-full bg-primary px-8 py-3.5 text-sm font-bold text-on-primary shadow-lg transition hover:brightness-110">
              {cta}
            </a>
          </div>
        </section>
      ) : (
        <section className="relative overflow-hidden border-b border-line">
          <div
            className="absolute inset-0 -z-10"
            style={{ background: "radial-gradient(60% 80% at 50% 0%, color-mix(in oklab, var(--c-primary) 14%, transparent), transparent 70%)" }}
          />
          <div className="mx-auto flex max-w-3xl flex-col items-center gap-4 px-4 py-16 text-center md:py-24">
            <h1 className="text-4xl leading-tight font-extrabold text-balance text-primary md:text-6xl">{title}</h1>
            {subtitle ? <p className="max-w-xl text-base text-muted md:text-lg">{subtitle}</p> : null}
            <a href="#products" className="mt-3 rounded-full bg-primary px-8 py-3.5 text-sm font-bold text-on-primary shadow-md transition hover:brightness-110">
              {cta}
            </a>
          </div>
        </section>
      )}

      {/* categories */}
      {categories.length > 0 ? (
        <section className="mx-auto max-w-6xl px-4 pt-12">
          <div className="-mx-4 flex snap-x gap-3 overflow-x-auto px-4 pb-2 [scrollbar-width:none]">
            {categories.map((c) => (
              <Link
                key={c.id}
                to={href(`/category/${c.slug}`)}
                prefetch="intent"
                className="group flex shrink-0 snap-start flex-col items-center gap-2"
              >
                <span className="grid size-20 place-items-center overflow-hidden rounded-full border border-line bg-surface md:size-24">
                  {c.image_url ? (
                    <img src={thumbUrl(c.image_url)!} alt="" loading="lazy" className="size-full object-cover transition group-hover:scale-105" />
                  ) : (
                    <span className="text-2xl font-extrabold text-primary">{tr(c.name).slice(0, 1)}</span>
                  )}
                </span>
                <span className="text-sm font-semibold">{tr(c.name)}</span>
              </Link>
            ))}
          </div>
        </section>
      ) : null}

      {featured.length > 0 ? <Grid title={t("store.featured")} products={featured.slice(0, 8)} priority /> : null}
      <div id="products" className="scroll-mt-20">
        <Grid title={t("store.allProducts")} products={products} priority={!featured.length} initial={24} />
      </div>

      {/* features */}
      {settings.features.length > 0 ? (
        <section className="mx-auto mt-20 max-w-6xl px-4">
          <div className="grid gap-4 sm:grid-cols-3">
            {settings.features.map((f, i) => (
              <div key={i} className="card flex items-center gap-4 p-5">
                <span className="grid size-12 shrink-0 place-items-center rounded-full bg-primary/10 text-primary">
                  <FeatureIcon name={f.icon} className="size-6" />
                </span>
                <div>
                  <p className="font-bold">{tr(f.title)}</p>
                  <p className="text-sm text-muted">{tr(f.text)}</p>
                </div>
              </div>
            ))}
          </div>
        </section>
      ) : null}
    </>
  );
}

/**
 * Renders the first `initial` cards on the server; the rest appear on "show more" from data the
 * page already has. Keeps the server render (and CPU per uncached request) flat as the catalog grows.
 */
function Grid({ title, products, priority, initial }: { title: string; products: ProductCardT[]; priority?: boolean; initial?: number }) {
  const { href, tr, money, t } = useStore();
  const [expanded, setExpanded] = useState(false);
  const visible = initial && !expanded ? products.slice(0, initial) : products;
  return (
    <section className="mx-auto max-w-6xl px-4 pt-14">
      <h2 className="mb-6 text-2xl font-extrabold">{title}</h2>
      {products.length === 0 ? (
        <p className="py-16 text-center text-muted">{t("store.noProducts")}</p>
      ) : (
        <div className="grid grid-cols-2 gap-x-4 gap-y-8 md:grid-cols-3 lg:grid-cols-4">
          {visible.map((p, i) => (
            <ProductCard
              key={p.id}
              product={p}
              to={href(`/product/${p.slug}`)}
              name={tr(p.name)}
              money={money}
              soldOutLabel={t("store.soldOut")}
              priority={priority && i < 4}
            />
          ))}
        </div>
      )}
      {visible.length < products.length ? (
        <div className="mt-8 text-center">
          <button
            type="button"
            onClick={() => setExpanded(true)}
            className="rounded-full border border-line bg-surface px-7 py-3 text-sm font-bold transition hover:border-primary hover:text-primary"
          >
            {t("store.showMore", { count: products.length - visible.length })}
          </button>
        </div>
      ) : null}
    </section>
  );
}
