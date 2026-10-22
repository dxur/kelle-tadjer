import { ProductCard } from "~/components/store/bits";
import { storeFromMatches, storeMeta } from "~/components/store/meta";
import { useTrackView } from "~/lib/client";
import { pick } from "~/lib/i18n";
import { getCatalog } from "~/lib/server/catalog.server";
import { envOf } from "~/lib/server/db.server";
import { useStore } from "~/lib/store";
import type { Route } from "./+types/category";

export async function loader({ params, context }: Route.LoaderArgs) {
  const { categories, products } = await getCatalog(envOf(context));
  const category = categories.find((c) => c.slug === params.slug);
  if (!category) throw new Response("Not found", { status: 404 });
  return { category, products: products.filter((p) => p.category_id === category.id) };
}

export const meta: Route.MetaFunction = ({ matches, data }) => {
  const store = storeFromMatches(matches);
  return storeMeta(matches, { title: data && store ? pick(data.category.name, store.locale) : undefined, image: data?.category.image_url });
};

export default function CategoryPage({ loaderData }: Route.ComponentProps) {
  const { href, tr, money, t } = useStore();
  const { category, products } = loaderData;
  useTrackView(["store"]);
  return (
    <section className="mx-auto max-w-6xl px-4 pt-10">
      <h1 className="text-3xl font-extrabold">{tr(category.name)}</h1>
      <p className="mt-1 text-sm text-muted">{t("store.productCount", { count: products.length })}</p>
      {products.length === 0 ? (
        <p className="py-20 text-center text-muted">{t("store.noProducts")}</p>
      ) : (
        <div className="mt-8 grid grid-cols-2 gap-x-4 gap-y-8 md:grid-cols-3 lg:grid-cols-4">
          {products.map((p, i) => (
            <ProductCard
              key={p.id}
              product={p}
              to={href(`/product/${p.slug}`)}
              name={tr(p.name)}
              money={money}
              soldOutLabel={t("store.soldOut")}
              priority={i < 4}
            />
          ))}
        </div>
      )}
    </section>
  );
}
