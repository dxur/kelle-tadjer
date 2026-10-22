import { Building2, Home } from "lucide-react";
import { useEffect, useState } from "react";
import { useFetcher } from "react-router";
import { Field, Input, Select, Textarea } from "~/components/ui";
import { currentSource, getAttribution, newEventId } from "~/lib/client";
import { pick, useI18n, type Locale, type MessageKey } from "~/lib/i18n";
import type { CheckoutResult } from "~/lib/server/checkout.server";
import type { Region, ShippingType } from "~/lib/types";
import { cn, isValidPhone } from "~/lib/utils";

export type Customer = {
  customerName: string;
  customerPhone: string;
  regionId: string;
  shippingType: ShippingType;
  commune: string;
  address: string;
  note: string;
};

export const emptyCustomer: Customer = {
  customerName: "",
  customerPhone: "",
  regionId: "",
  shippingType: "home",
  commune: "",
  address: "",
  note: "",
};

export type CheckoutRules = {
  requireCommune: boolean;
  requireAddressForHome: boolean;
  showNotes: boolean;
  turnstileSiteKey: string;
};

export type FieldErrors = Partial<Record<keyof Customer, string>>;

export function validateCustomer(c: Customer, rules: CheckoutRules, t: (k: MessageKey) => string): FieldErrors {
  const e: FieldErrors = {};
  if (c.customerName.trim().length < 2) e.customerName = t("order.error.invalid_name");
  if (!isValidPhone(c.customerPhone)) e.customerPhone = t("order.error.invalid_phone");
  if (!c.regionId) e.regionId = t("order.error.invalid_region");
  if (rules.requireCommune && !c.commune.trim()) e.commune = t("order.error.required");
  if (rules.requireAddressForHome && c.shippingType === "home" && !c.address.trim()) e.address = t("order.error.required");
  return e;
}

export function shippingPrice(region: Region | undefined, type: ShippingType) {
  if (!region) return null;
  return type === "home" ? region.home_price : region.desk_price;
}

export function CustomerFields({
  value,
  onChange,
  regions,
  rules,
  errors,
  money,
  locale,
}: {
  value: Customer;
  onChange: (c: Customer) => void;
  regions: Region[];
  rules: CheckoutRules;
  errors: FieldErrors;
  money: (n: number) => string;
  locale: Locale;
}) {
  const { t } = useI18n();
  const region = regions.find((r) => r.id === value.regionId);
  const set = (patch: Partial<Customer>) => onChange({ ...value, ...patch });

  // If the chosen region doesn't support the selected delivery type, switch automatically.
  useEffect(() => {
    if (!region) return;
    if (value.shippingType === "home" && !region.home_enabled && region.desk_enabled) set({ shippingType: "desk" });
    if (value.shippingType === "desk" && !region.desk_enabled && region.home_enabled) set({ shippingType: "home" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [region?.id]);

  return (
    <div className="grid gap-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t("order.name")} error={errors.customerName}>
          <Input
            name="name"
            autoComplete="name"
            value={value.customerName}
            onChange={(e) => set({ customerName: e.target.value })}
            aria-invalid={!!errors.customerName}
            placeholder={t("order.namePlaceholder")}
          />
        </Field>
        <Field label={t("order.phone")} error={errors.customerPhone}>
          <Input
            name="tel"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            dir="ltr"
            className="text-start"
            value={value.customerPhone}
            onChange={(e) => set({ customerPhone: e.target.value })}
            aria-invalid={!!errors.customerPhone}
            placeholder="05 55 55 55 55"
          />
        </Field>
        <Field label={t("order.region")} error={errors.regionId}>
          <Select value={value.regionId} onChange={(e) => set({ regionId: e.target.value })} aria-invalid={!!errors.regionId}>
            <option value="">{t("order.chooseRegion")}</option>
            {regions.map((r) => (
              <option key={r.id} value={r.id}>
                {r.code ? `${r.code.padStart(2, "0")} - ` : ""}
                {pick(r.name, locale)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t("order.commune")} error={errors.commune}>
          <Input value={value.commune} onChange={(e) => set({ commune: e.target.value })} aria-invalid={!!errors.commune} />
        </Field>
      </div>

      <div>
        <p className="mb-1.5 text-sm font-medium">{t("order.delivery")}</p>
        <div className="grid grid-cols-2 gap-3">
          {(["home", "desk"] as const).map((type) => {
            const enabled = !region || (type === "home" ? region.home_enabled : region.desk_enabled);
            const price = shippingPrice(region, type);
            const Icon = type === "home" ? Home : Building2;
            return (
              <button
                type="button"
                key={type}
                disabled={!enabled}
                onClick={() => set({ shippingType: type })}
                className={cn(
                  "flex items-center gap-3 rounded-[calc(var(--radius)*0.7)] border p-3 text-start transition disabled:opacity-40",
                  value.shippingType === type ? "border-primary bg-primary/6 ring-1 ring-primary" : "border-line bg-surface hover:border-fg/30",
                )}
              >
                <Icon className={cn("size-5 shrink-0", value.shippingType === type ? "text-primary" : "text-muted")} />
                <span className="grid">
                  <span className="text-sm font-semibold">{t(type === "home" ? "order.home" : "order.desk")}</span>
                  <span className="text-xs text-muted tabular">
                    {price == null ? t("order.pickRegionFirst") : price === 0 ? t("order.free") : money(price)}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {value.shippingType === "home" ? (
        <Field label={t("order.address")} error={errors.address}>
          <Input value={value.address} onChange={(e) => set({ address: e.target.value })} aria-invalid={!!errors.address} autoComplete="street-address" />
        </Field>
      ) : null}

      {rules.showNotes ? (
        <Field label={t("order.note")}>
          <Textarea rows={2} value={value.note} onChange={(e) => set({ note: e.target.value })} />
        </Field>
      ) : null}

      <Turnstile siteKey={rules.turnstileSiteKey} />
    </div>
  );
}

function Turnstile({ siteKey }: { siteKey: string }) {
  useEffect(() => {
    if (!siteKey || document.getElementById("cf-turnstile-js")) return;
    const s = document.createElement("script");
    s.id = "cf-turnstile-js";
    s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js";
    s.async = true;
    s.defer = true;
    document.head.appendChild(s);
  }, [siteKey]);
  if (!siteKey) return null;
  return <div className="cf-turnstile" data-sitekey={siteKey} data-size="flexible" />;
}

/** Submits an order payload to a route action and exposes the typed result. */
export function useOrderSubmit(action: string) {
  const fetcher = useFetcher<CheckoutResult>();
  const [eventId, setEventId] = useState<string | null>(null);
  const submit = (form: HTMLFormElement, payload: Record<string, unknown>) => {
    const id = newEventId();
    setEventId(id);
    const attribution = getAttribution();
    const fd = new FormData(form);
    fd.set(
      "payload",
      JSON.stringify({
        ...payload,
        eventId: id,
        utm: attribution.utm,
        referrer: attribution.referrer,
        trafficSource: currentSource(),
        pageUrl: window.location.href,
      }),
    );
    fetcher.submit(fd, { method: "post", action });
  };
  return { submit, result: fetcher.data, busy: fetcher.state !== "idle", eventId };
}
