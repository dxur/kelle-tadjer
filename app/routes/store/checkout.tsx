import { Lock } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { storeMeta } from "~/components/store/meta";
import { CustomerFields, emptyCustomer, shippingPrice, useOrderSubmit, validateCustomer, type FieldErrors } from "~/components/store/order-form";
import { Button, EmptyState } from "~/components/ui";
import { cart, track, trackEvents, useCart } from "~/lib/client";
import { isLocale, type MessageKey } from "~/lib/i18n";
import { toMajor } from "~/lib/money";
import { getRegions } from "~/lib/server/catalog.server";
import { handleCheckout } from "~/lib/server/checkout.server";
import { turnstileSiteKey } from "~/lib/server/integrations.server";
import { envOf } from "~/lib/server/db.server";
import { getSettings } from "~/lib/server/settings.server";
import { thumbUrl } from "~/lib/images";
import { useStore } from "~/lib/store";
import type { Route } from "./+types/checkout";

export async function loader({ context }: Route.LoaderArgs) {
  const env = envOf(context);
  const [regions, settings] = await Promise.all([getRegions(env), getSettings(env)]);
  const { requireCommune, requireAddressForHome, showNotes } = settings.checkout;
  return { regions, rules: { requireCommune, requireAddressForHome, showNotes, turnstileSiteKey: turnstileSiteKey(env) } };
}

export async function action({ request, context, params }: Route.ActionArgs) {
  const settings = await getSettings(envOf(context));
  const locale = isLocale(params.lang) ? params.lang : settings.defaultLocale;
  return handleCheckout(request, context, { locale });
}

export const meta: Route.MetaFunction = ({ matches }) => storeMeta(matches, { noindex: true });

export default function CheckoutPage({ loaderData }: Route.ComponentProps) {
  const { regions, rules } = loaderData;
  const { t, money, href, locale, settings } = useStore();
  const { lines, subtotal, count } = useCart();
  const navigate = useNavigate();
  const [customer, setCustomer] = useState(emptyCustomer);
  const [errors, setErrors] = useState<FieldErrors>({});
  const { submit, result, busy, eventId } = useOrderSubmit(href("/checkout"));
  const formRef = useRef<HTMLFormElement>(null);

  const region = regions.find((r) => r.id === customer.regionId);
  const shipping = shippingPrice(region, customer.shippingType);
  const total = subtotal + (shipping ?? 0);

  useEffect(() => {
    if (lines.length) {
      track("InitiateCheckout", { value: toMajor(subtotal), currency: settings.currency, quantity: count });
      trackEvents([{ scope: "store", type: "checkout" }]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!result) return;
    if (result.ok) {
      track("Purchase", { value: toMajor(result.total), currency: result.currency, contentIds: lines.map((l) => l.productId), quantity: count }, eventId ?? undefined);
      cart.clear();
      navigate(href(`/order/${result.orderId}`), { replace: true });
    } else if (result.field) {
      setErrors({ [result.field]: t(`order.error.${result.error}` as MessageKey) });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result]);

  if (!lines.length && !busy && !(result && result.ok)) {
    return (
      <div className="mx-auto max-w-lg px-4 pt-16">
        <div className="card">
          <EmptyState
            title={t("store.cartEmpty")}
            action={
              <Link to={href("/")} className="inline-flex rounded-full bg-primary px-6 py-2.5 text-sm font-bold text-on-primary">
                {t("store.continueShopping")}
              </Link>
            }
          />
        </div>
      </div>
    );
  }

  const onSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const errs = validateCustomer(customer, rules, t);
    setErrors(errs);
    if (Object.keys(errs).length) return;
    submit(e.currentTarget, {
      ...customer,
      items: lines.map((l) => ({ productId: l.productId, variantId: l.variantId, selection: l.selection, quantity: l.quantity })),
    });
  };

  const serverError = result && !result.ok && !result.field ? t(`order.error.${result.error}` as MessageKey) : null;

  return (
    <div className="mx-auto max-w-5xl px-4 pt-10">
      <h1 className="mb-6 text-3xl font-extrabold">{t("store.checkout")}</h1>
      <form ref={formRef} onSubmit={onSubmit} noValidate className="grid gap-6 md:grid-cols-[1fr_340px]">
        <div className="card p-5 md:p-6">
          <CustomerFields value={customer} onChange={setCustomer} regions={regions} rules={rules} errors={errors} money={money} locale={locale} />
        </div>
        <aside className="card h-fit p-5 md:sticky md:top-24">
          <h2 className="mb-4 font-bold">{t("order.summary")}</h2>
          <ul className="grid gap-3 border-b border-line pb-4">
            {lines.map((l) => (
              <li key={cart.key(l)} className="flex gap-3">
                <div className="relative size-14 shrink-0 overflow-hidden rounded-lg bg-line/40">
                  {l.image ? <img src={thumbUrl(l.image)!} alt="" className="size-full object-cover" /> : null}
                  <span className="absolute top-0 grid size-5 place-items-center rounded-bl-lg bg-fg text-[10px] font-bold text-surface [inset-inline-end:0]">{l.quantity}</span>
                </div>
                <div className="min-w-0 flex-1 text-sm">
                  <p className="line-clamp-1 font-semibold">{l.name}</p>
                  {l.variantLabel ? <p className="line-clamp-1 text-xs text-muted">{l.variantLabel}</p> : null}
                </div>
                <span className="text-sm font-semibold tabular">{money(l.price * l.quantity)}</span>
              </li>
            ))}
          </ul>
          <dl className="grid gap-2 py-4 text-sm">
            <div className="flex justify-between">
              <dt className="text-muted">{t("order.subtotal")}</dt>
              <dd className="tabular">{money(subtotal)}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-muted">{t("order.shipping")}</dt>
              <dd className="tabular">{shipping == null ? "—" : shipping === 0 ? t("order.free") : money(shipping)}</dd>
            </div>
            <div className="flex justify-between border-t border-line pt-3 text-lg font-extrabold">
              <dt>{t("order.total")}</dt>
              <dd className="text-primary tabular">{money(total)}</dd>
            </div>
          </dl>
          {serverError ? <p className="mb-3 rounded-lg bg-red-50 p-3 text-sm font-medium text-red-700">{serverError}</p> : null}
          <Button type="submit" size="lg" loading={busy} className="w-full">
            {t("order.confirm")}
          </Button>
          <p className="mt-3 flex items-center justify-center gap-1.5 text-xs text-muted">
            <Lock className="size-3.5" /> {t("order.codNote")}
          </p>
        </aside>
      </form>
    </div>
  );
}
