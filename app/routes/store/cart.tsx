import { ShoppingBag, Trash2 } from "lucide-react";
import { Link } from "react-router";
import { QtyStepper } from "~/components/store/bits";
import { storeMeta } from "~/components/store/meta";
import { EmptyState } from "~/components/ui";
import { cart, useCart } from "~/lib/client";
import { thumbUrl } from "~/lib/images";
import { useStore } from "~/lib/store";
import type { Route } from "./+types/cart";

export const meta: Route.MetaFunction = ({ matches }) => storeMeta(matches, { noindex: true });

export default function CartPage() {
  const { lines, subtotal, count } = useCart();
  const { t, money, href } = useStore();

  return (
    <div className="mx-auto max-w-5xl px-4 pt-10">
      <h1 className="mb-6 text-3xl font-extrabold">{t("store.cart")}</h1>
      {lines.length === 0 ? (
        <div className="card">
          <EmptyState
            icon={<ShoppingBag />}
            title={t("store.cartEmpty")}
            action={
              <Link to={href("/")} className="inline-flex rounded-full bg-primary px-6 py-2.5 text-sm font-bold text-on-primary">
                {t("store.continueShopping")}
              </Link>
            }
          />
        </div>
      ) : (
        <div className="grid gap-6 md:grid-cols-[1fr_320px]">
          <ul className="card divide-y divide-line">
            {lines.map((l) => {
              const key = cart.key(l);
              return (
                <li key={key} className="flex gap-4 p-4">
                  <Link to={href(`/product/${l.slug}`)} className="size-22 shrink-0 overflow-hidden rounded-lg bg-line/40">
                    {l.image ? <img src={thumbUrl(l.image)!} alt="" className="size-full object-cover" /> : null}
                  </Link>
                  <div className="flex min-w-0 flex-1 flex-col">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <Link to={href(`/product/${l.slug}`)} className="line-clamp-2 font-semibold hover:text-primary">
                          {l.name}
                        </Link>
                        {l.variantLabel ? <p className="mt-0.5 text-xs text-muted">{l.variantLabel}</p> : null}
                      </div>
                      <button onClick={() => cart.remove(key)} className="p-1 text-muted hover:text-red-600" aria-label={t("common.remove")}>
                        <Trash2 className="size-4" />
                      </button>
                    </div>
                    <div className="mt-auto flex items-center justify-between pt-3">
                      <QtyStepper size="sm" value={l.quantity} onChange={(q) => cart.setQty(key, q)} />
                      <span className="font-bold tabular">{money(l.price * l.quantity)}</span>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
          <aside className="card h-fit p-5">
            <div className="flex justify-between text-sm">
              <span className="text-muted">{t("store.items", { count })}</span>
              <span className="font-semibold tabular">{money(subtotal)}</span>
            </div>
            <p className="mt-2 text-xs text-muted">{t("store.shippingNext")}</p>
            <Link
              to={href("/checkout")}
              className="mt-5 flex h-12 items-center justify-center rounded-[calc(var(--radius)*0.7)] bg-primary font-bold text-on-primary transition hover:brightness-110"
            >
              {t("store.checkout")}
            </Link>
          </aside>
        </div>
      )}
    </div>
  );
}
