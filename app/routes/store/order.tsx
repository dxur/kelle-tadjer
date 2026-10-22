import { CheckCircle2 } from "lucide-react";
import { Link } from "react-router";
import { storeMeta } from "~/components/store/meta";
import { all, envOf, first } from "~/lib/server/db.server";
import { getSettings } from "~/lib/server/settings.server";
import { pick } from "~/lib/i18n";
import { useStore } from "~/lib/store";
import type { Route } from "./+types/order";

/** Public confirmation page. The id is an unguessable uuid; only non-sensitive fields are returned. */
export async function loader({ params, context }: Route.LoaderArgs) {
  const env = envOf(context);
  const order = await first<{
    id: string;
    number: number;
    subtotal: number;
    shipping_price: number;
    total: number;
    shipping_type: string;
    region_name: string;
    customer_phone: string;
    created_at: number;
  }>(
    env.DB,
    "SELECT id, number, subtotal, shipping_price, total, shipping_type, region_name, customer_phone, created_at FROM orders WHERE id = ?",
    params.id,
  );
  if (!order || Date.now() - order.created_at > 30 * 86_400_000) throw new Response("Not found", { status: 404 });
  const items = await all<{ name: string; variant_label: string | null; quantity: number; line_total: number }>(
    env.DB,
    "SELECT name, variant_label, quantity, line_total FROM order_items WHERE order_id = ?",
    order.id,
  );
  const settings = await getSettings(env);
  const phone = order.customer_phone.replace(/\s/g, "");
  return {
    order: { ...order, customer_phone: phone.length > 4 ? `${phone.slice(0, 2)}•••••${phone.slice(-2)}` : phone },
    items,
    thankYou: settings.checkout.thankYou,
  };
}

export const meta: Route.MetaFunction = ({ matches }) => storeMeta(matches, { noindex: true });

export default function OrderPage({ loaderData }: Route.ComponentProps) {
  const { order, items, thankYou } = loaderData;
  const { t, money, href, locale } = useStore();
  return (
    <div className="mx-auto max-w-2xl px-4 pt-12">
      <div className="card p-8 text-center">
        <CheckCircle2 className="mx-auto size-16 text-primary" strokeWidth={1.6} />
        <h1 className="mt-4 text-2xl font-extrabold md:text-3xl">{t("order.thanksTitle")}</h1>
        <p className="mt-2 text-muted">
          {t("order.number")} <span className="font-bold text-fg tabular">#{order.number}</span>
        </p>
        <p className="mx-auto mt-3 max-w-md text-sm text-muted">
          {pick(thankYou, locale) || t("order.thanksText", { phone: order.customer_phone })}
        </p>
      </div>
      <div className="card mt-5 p-6">
        <h2 className="mb-3 font-bold">{t("order.summary")}</h2>
        <ul className="grid gap-2 text-sm">
          {items.map((i, idx) => (
            <li key={idx} className="flex justify-between gap-4">
              <span>
                {i.name}
                {i.variant_label ? <span className="text-muted"> ({i.variant_label})</span> : null} × {i.quantity}
              </span>
              <span className="tabular">{money(i.line_total)}</span>
            </li>
          ))}
        </ul>
        <dl className="mt-4 grid gap-1.5 border-t border-line pt-3 text-sm">
          <div className="flex justify-between">
            <dt className="text-muted">{t("order.subtotal")}</dt>
            <dd className="tabular">{money(order.subtotal)}</dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-muted">
              {t("order.shipping")} · {order.region_name} · {t(order.shipping_type === "home" ? "order.home" : "order.desk")}
            </dt>
            <dd className="tabular">{money(order.shipping_price)}</dd>
          </div>
          <div className="flex justify-between pt-2 text-lg font-extrabold">
            <dt>{t("order.total")}</dt>
            <dd className="text-primary tabular">{money(order.total)}</dd>
          </div>
        </dl>
      </div>
      <div className="mt-6 text-center">
        <Link to={href("/")} className="inline-flex rounded-full bg-primary px-6 py-2.5 text-sm font-bold text-on-primary">
          {t("store.continueShopping")}
        </Link>
      </div>
    </div>
  );
}
