import { Plus, Trash2 } from "lucide-react";
import { Button, IconButton, Input, Select } from "~/components/ui";
import { MoneyInput } from "~/components/admin/kit";
import { useAdmin } from "~/lib/admin";
import type { ItemCatalogProduct } from "~/lib/server/orders.server";

/** One editable line. `unitPrice` null = use the current catalog price (the server decides). */
export type EditorLine = { key: number; productId: string; variantId: string; quantity: number; unitPrice: number | null };

let nextKey = 1;
export const newLine = (patch: Partial<EditorLine> = {}): EditorLine => ({
  key: nextKey++,
  productId: "",
  variantId: "",
  quantity: 1,
  unitPrice: null,
  ...patch,
});

/** Display-only pricing (the server recomputes everything). */
export function priceLines(lines: EditorLine[], products: ItemCatalogProduct[]) {
  const byId = new Map(products.map((p) => [p.id, p]));
  const priced = lines.map((l) => {
    const p = byId.get(l.productId);
    if (!p) return { line: l, p: null, unit: null as number | null, available: null as number | null, complete: false };
    const v = p.hasOptions ? p.variants.find((x) => x.id === l.variantId) : undefined;
    if (p.hasOptions && !v) return { line: l, p, unit: null, available: null, complete: false };
    const catalog = v ? (v.price ?? p.price) : p.price;
    const available = p.trackStock ? (v ? v.stock : p.stock) : null;
    return { line: l, p, unit: l.unitPrice ?? catalog, available, complete: true };
  });
  const subtotal = priced.reduce((sum, x) => sum + (x.complete && x.unit != null ? x.unit * x.line.quantity : 0), 0);
  const incomplete = priced.some((x) => x.p && !x.complete);
  return { priced, subtotal, incomplete, filled: lines.filter((l) => l.productId) };
}

/** The product picker / line editor shared by "new order" and "edit items". Controlled. */
export function OrderItemsEditor({
  products,
  lines,
  onChange,
  allowPrice,
  extraStock,
}: {
  products: ItemCatalogProduct[];
  lines: EditorLine[];
  onChange: (lines: EditorLine[]) => void;
  /** Show a unit price field (agents may keep a negotiated price). */
  allowPrice?: boolean;
  /** Stock already held by this order, per variant id or `p:<productId>` (the editor gives it back). */
  extraStock?: Record<string, number>;
}) {
  const { t, money, tr } = useAdmin();
  const { priced } = priceLines(lines, products);
  const update = (key: number, patch: Partial<EditorLine>) => onChange(lines.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  return (
    <div className="grid gap-3 p-5">
      {!products.length ? <p className="text-sm text-muted">{t("neworder.noProducts")}</p> : null}
      {!lines.length && products.length ? <p className="text-sm text-muted">{t("neworder.noItems")}</p> : null}
      {priced.map(({ line: l, p, unit, available, complete }) => {
        const held = p ? (extraStock?.[l.variantId || `p:${p.id}`] ?? 0) : 0;
        const left = available != null ? available + held : null;
        const stockWarning =
          left != null && l.quantity > left ? (left > 0 ? t("neworder.stockLeft", { count: left }) : t("neworder.outOfStock")) : null;
        return (
          <div key={l.key} className="grid min-w-0 gap-2 rounded-lg border border-line p-3">
            <div className="grid gap-2 sm:grid-cols-2">
              <Select
                aria-label={t("neworder.product")}
                value={l.productId}
                onChange={(e) => update(l.key, { productId: e.target.value, variantId: "", unitPrice: null })}
              >
                <option value="">{t("neworder.chooseProduct")}</option>
                {products.map((prod) => (
                  <option key={prod.id} value={prod.id}>
                    {tr(prod.name)}
                  </option>
                ))}
              </Select>
              {p?.hasOptions ? (
                <Select aria-label={t("neworder.variant")} value={l.variantId} onChange={(e) => update(l.key, { variantId: e.target.value, unitPrice: null })}>
                  <option value="">{t("neworder.chooseVariant")}</option>
                  {p.variants.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </Select>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Input
                type="number"
                inputMode="numeric"
                min={1}
                max={999}
                dir="ltr"
                aria-label={t("neworder.quantity")}
                value={l.quantity}
                className="w-24 tabular"
                onChange={(e) => update(l.key, { quantity: Math.min(999, Math.max(1, Math.floor(Number(e.target.value)) || 1)) })}
              />
              {allowPrice && complete ? (
                <div className="w-36" title={t("order.itemsPriceHint")}>
                  <MoneyInput value={unit} onChange={(v) => update(l.key, { unitPrice: v ?? 0 })} />
                </div>
              ) : null}
              <div className="min-w-0 flex-1 text-sm">
                {complete && unit != null ? (
                  <p className="tabular">
                    {money(unit)} × {l.quantity} = <b>{money(unit * l.quantity)}</b>
                  </p>
                ) : p ? (
                  <p className="text-muted">{t("neworder.chooseVariant")}</p>
                ) : null}
                {stockWarning ? <p className="mt-0.5 text-xs font-medium text-red-600">{stockWarning}</p> : null}
              </div>
              <IconButton label={t("common.remove")} onClick={() => onChange(lines.filter((x) => x.key !== l.key))} className="text-red-600">
                <Trash2 className="size-4" />
              </IconButton>
            </div>
          </div>
        );
      })}
      {products.length ? (
        <Button size="sm" variant="secondary" className="justify-self-start" onClick={() => onChange([...lines, newLine()])}>
          <Plus className="size-3.5" /> {t("neworder.addItem")}
        </Button>
      ) : null}
    </div>
  );
}
