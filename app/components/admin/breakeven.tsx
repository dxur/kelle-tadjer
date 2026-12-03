import { useMemo, useState } from "react";
import { MoneyInput } from "~/components/admin/kit";
import { Card, CardHeader, Field, Input } from "~/components/ui";
import { useAdmin } from "~/lib/admin";
import { formatNumber } from "~/lib/money";
import { toMinor } from "~/lib/money";

export type BreakEvenPreset = {
  price: number;
  cost: number;
  delivery: number;
  returnFee: number;
  confirm: number; // percent
  deliveryRate: number; // percent
  cpl: number;
};

export const EMPTY_PRESET: BreakEvenPreset = { price: 0, cost: 0, delivery: 0, returnFee: 0, confirm: 60, deliveryRate: 70, cpl: 0 };

/** Pure math, minor units in and out. */
export function breakEven(v: BreakEvenPreset & { fixed: number }) {
  const k = v.confirm / 100;
  const d = v.deliveryRate / 100;
  const c = v.price - v.cost - v.delivery;
  const r = v.returnFee;
  const beCpl = k * (d * c - (1 - d) * r);
  const ppl = beCpl - v.cpl;
  const kd = k * d;
  return {
    c,
    beCpl,
    ppl,
    ppd: kd > 0 ? ppl / kd : null,
    beCpa: d > 0 ? c - ((1 - d) / d) * r : null,
    bePrice: kd > 0 ? v.cost + v.delivery + (v.cpl / k + (1 - d) * r) / d : null,
    leads: ppl > 0 && v.fixed > 0 ? Math.ceil(v.fixed / ppl) : null,
  };
}

export function BreakEvenCalculator({ preset, fixedMonthly }: { preset: BreakEvenPreset; fixedMonthly: number }) {
  const { t, money } = useAdmin();
  const [v, setV] = useState(preset);
  const [fixed, setFixed] = useState<number | null>(fixedMonthly);
  const [usd, setUsd] = useState("");
  const [rate, setRate] = useState("");
  const usdCpl = Number(usd) > 0 && Number(rate) > 0 ? toMinor(Number(usd) * Number(rate)) : null;
  const cpl = usdCpl ?? v.cpl;
  const out = useMemo(() => breakEven({ ...v, cpl, fixed: fixed ?? 0 }), [v, cpl, fixed]);
  const set = (patch: Partial<BreakEvenPreset>) => setV((x) => ({ ...x, ...patch }));
  const mi = (key: "price" | "cost" | "delivery" | "returnFee" | "cpl") => (
    <MoneyInput value={v[key]} onChange={(n) => set({ [key]: n ?? 0 })} />
  );
  const pct = (key: "confirm" | "deliveryRate") => (
    <Input type="number" dir="ltr" min={0} max={100} step="any" value={v[key]} onChange={(e) => set({ [key]: Number(e.target.value) || 0 })} />
  );
  const signed = (n: number | null) => (n == null ? "—" : <span className={n < 0 ? "text-red-600" : "text-emerald-600"}>{money(Math.round(n))}</span>);

  return (
    <Card className="min-w-0">
      <CardHeader title={t("be.title")} description={t("be.description")} />
      <div className="grid gap-5 p-5 lg:grid-cols-2">
        <div className="grid min-w-0 grid-cols-2 gap-3">
          <Field label={t("be.price")}>{mi("price")}</Field>
          <Field label={t("be.cost")}>{mi("cost")}</Field>
          <Field label={t("be.delivery")}>{mi("delivery")}</Field>
          <Field label={t("be.returnFee")}>{mi("returnFee")}</Field>
          <Field label={t("be.confirm")}>{pct("confirm")}</Field>
          <Field label={t("be.deliveryRate")}>{pct("deliveryRate")}</Field>
          <Field label={t("be.cpl")}>{usdCpl != null ? <Input readOnly dir="ltr" value={money(usdCpl)} /> : mi("cpl")}</Field>
          <Field label={t("be.fixed")} hint={t("be.fixedHint")}>
            <MoneyInput value={fixed} nullable onChange={setFixed} />
          </Field>
          <Field label={t("be.usd")}>
            <Input type="number" dir="ltr" min={0} step="any" value={usd} onChange={(e) => setUsd(e.target.value)} />
          </Field>
          <Field label={t("be.rate")}>
            <Input type="number" dir="ltr" min={0} step="any" value={rate} onChange={(e) => setRate(e.target.value)} />
          </Field>
        </div>
        <dl className="grid min-w-0 content-start gap-2 text-sm tabular">
          <Out label={t("be.ppl")} value={signed(out.ppl)} strong />
          <Out label={t("be.ppd")} value={signed(out.ppd)} />
          <Out label={t("be.beCpl")} value={signed(out.beCpl)} />
          <Out label={t("be.beCpa")} value={signed(out.beCpa)} />
          <Out label={t("be.bePrice")} value={out.bePrice == null ? "—" : money(Math.round(out.bePrice))} />
          <Out label={t("be.leadsNeeded")} value={out.leads != null ? formatNumber(out.leads) : (fixed ?? 0) > 0 ? t("be.never") : "—"} />
          <details className="mt-2 text-xs text-muted">
            <summary className="cursor-pointer font-semibold">{t("be.how")}</summary>
            <pre className="mt-2 whitespace-pre-wrap font-sans leading-relaxed">{t("be.formulas")}</pre>
          </details>
        </dl>
      </div>
    </Card>
  );
}

function Out({ label, value, strong }: { label: string; value: React.ReactNode; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-line pb-2">
      <dt className="text-muted">{label}</dt>
      <dd className={strong ? "text-base font-bold" : "font-semibold"}>{value}</dd>
    </div>
  );
}
