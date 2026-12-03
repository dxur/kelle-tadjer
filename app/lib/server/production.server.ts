/**
 * Production and supplier money: suppliers & workshops, materials and their stock, purchases,
 * workshop batches and supplier payments. The cost flow is described in the header of
 * migrations/0004_production_finance.sql and implemented here:
 *
 *   purchase   : materials.stock += qty, materials.avg_cost = weighted average
 *   batch sent : materials.stock -= qty, batch_materials.unit_cost = avg_cost at that moment
 *   batch recv : product/variant stock += good pieces, cost_price = weighted average with the new
 *                unit cost = (material_cost + labor_per_piece × received + extra_cost) / good pieces
 *
 * Every multi-statement write is one env.DB.batch(). Preconditions (status, stock) are also enforced
 * inside the batch: a NULL written into a NOT NULL column aborts the whole transaction, so a double
 * click or a concurrent request cannot apply a transition twice.
 */
import { parseLocalized, pick, type Locale } from "../i18n";
import { dayKey, isDay, safeJson } from "../utils";
import type { ProductOption } from "../types";
import { variantLabel } from "./catalog.server";
import { bump } from "./cache.server";
import { all, first, placeholders, now, uid, type AppEnv } from "./db.server";
import { getSettings } from "./settings.server";

/** Result shape `useJsonAction` understands. */
export type Outcome = { ok: true; id?: string } | { ok: false; error: string };
const fail = (error: string): Outcome => ({ ok: false, error });

export const SUPPLIER_KINDS = ["supplier", "workshop", "other"] as const;
export type SupplierKind = (typeof SUPPLIER_KINDS)[number];
export const PAYMENT_METHODS = ["cash", "transfer", "ccp", "other"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export const BATCH_STATUSES = ["draft", "in_progress", "received", "cancelled"] as const;
export type BatchStatus = (typeof BATCH_STATUSES)[number];

/** Tolerance for float comparisons on material quantities (stored rounded to 3 decimals). */
const EPS = 0.0005;
/** Material quantities: up to 3 decimals (fabric is bought in fractional meters). */
const qty = (n: unknown) => Math.round((Number(n) || 0) * 1000) / 1000;
/** Money and piece counts: non-negative integers. */
const whole = (n: unknown) => Math.max(0, Math.round(Number(n) || 0));
const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

/** Weighted average cost after adding `added` units at `unit` to `stock` units worth `cost` each. */
function blend(stock: number, cost: number, added: number, unit: number) {
  const s = Math.max(0, stock);
  return s > 0 ? Math.round((s * cost + added * unit) / (s + added)) : unit;
}

/** Store "today" in the store timezone (YYYY-MM-DD). */
export async function storeToday(env: AppEnv) {
  const s = await getSettings(env);
  return dayKey(Date.now(), s.timezone);
}

// ───────── types ─────────

export type Material = {
  id: string;
  name: string;
  unit: string;
  stock: number;
  avg_cost: number;
  note: string | null;
  is_active: boolean;
};

export type Supplier = {
  id: string;
  kind: SupplierKind;
  name: string;
  phone: string | null;
  note: string | null;
  is_active: boolean;
};

export type SupplierBalance = Supplier & {
  /** Σ purchases.total */
  purchases: number;
  /** Σ labour + extra cost of received batches */
  production: number;
  /** Σ supplier_payments.amount */
  paid: number;
  /** purchases + production − paid */
  owed: number;
};

export type Purchase = {
  id: string;
  number: number;
  day: string;
  total: number;
  note: string | null;
  supplier_id: string | null;
  supplier_name: string | null;
};

export type SupplierPayment = {
  id: string;
  day: string;
  amount: number;
  method: PaymentMethod;
  note: string | null;
  created_at: number;
};

export type BatchCost = {
  /** pieces the workshop is paid for (planned until received, then received + defective) */
  pieces: number;
  /** good pieces that reach stock */
  good: number;
  materials: number;
  labor: number;
  extra: number;
  total: number;
  /** total / good, null when nothing is good (yet) */
  unit: number | null;
  /** true before reception: figures are planned, not actual */
  estimated: boolean;
};

export type Batch = {
  id: string;
  number: number;
  status: BatchStatus;
  workshop_id: string | null;
  workshop_name: string | null;
  labor_cost_per_piece: number;
  extra_cost: number;
  /** actual when sent; for drafts, an estimate from current material averages */
  material_cost: number;
  sent_day: string | null;
  due_day: string | null;
  received_day: string | null;
  note: string | null;
  created_at: number;
  planned: number;
  received: number;
  defective: number;
  cost: BatchCost;
};

export type BatchMaterial = {
  id: string;
  material_id: string | null;
  label: string;
  quantity: number;
  unit_cost: number;
  /** current stock and average cost of the material (for drafts) */
  stock: number | null;
  avg_cost: number | null;
};

export type BatchOutput = {
  id: string;
  product_id: string | null;
  variant_id: string | null;
  label: string;
  planned: number;
  received: number;
  defective: number;
  unit_cost: number;
};

/** One selectable product or variant. `key` is `product_id|variant_id-or-empty`. */
export type OutputChoice = {
  key: string;
  product_id: string;
  variant_id: string | null;
  label: string;
  stock: number;
};

// ───────── cost ─────────

/** The cost of a batch, from its stored figures. Before reception it is an estimate from plans. */
export function batchCost(b: {
  status: BatchStatus;
  labor_cost_per_piece: number;
  extra_cost: number;
  material_cost: number;
  planned: number;
  received: number;
  defective: number;
}): BatchCost {
  if (b.status === "cancelled") return { pieces: 0, good: 0, materials: 0, labor: 0, extra: 0, total: 0, unit: null, estimated: false };
  const done = b.status === "received";
  const pieces = done ? b.received + b.defective : b.planned;
  const good = done ? b.received : b.planned;
  const labor = b.labor_cost_per_piece * pieces;
  const total = b.material_cost + labor + b.extra_cost;
  return {
    pieces,
    good,
    materials: b.material_cost,
    labor,
    extra: b.extra_cost,
    total,
    unit: good > 0 ? Math.round(total / good) : null,
    estimated: !done,
  };
}

// ───────── reads ─────────

type MaterialRow = Omit<Material, "is_active"> & { is_active: number };
const MATERIAL_COLS = "id, name, unit, stock, avg_cost, note, is_active";

export async function listMaterials(env: AppEnv): Promise<Material[]> {
  const rows = await all<MaterialRow>(env.DB, `SELECT ${MATERIAL_COLS} FROM materials ORDER BY is_active DESC, name COLLATE NOCASE`);
  return rows.map((r) => ({ ...r, is_active: r.is_active === 1 }));
}

type SupplierRow = Omit<Supplier, "is_active"> & { is_active: number };
const SUPPLIER_COLS = "id, kind, name, phone, note, is_active";

export async function listSuppliers(env: AppEnv, kind?: SupplierKind): Promise<Supplier[]> {
  const rows = kind
    ? await all<SupplierRow>(env.DB, `SELECT ${SUPPLIER_COLS} FROM suppliers WHERE kind = ? ORDER BY is_active DESC, name COLLATE NOCASE`, kind)
    : await all<SupplierRow>(env.DB, `SELECT ${SUPPLIER_COLS} FROM suppliers ORDER BY is_active DESC, name COLLATE NOCASE`);
  return rows.map((r) => ({ ...r, is_active: r.is_active === 1 }));
}

/** Balance owed to every supplier and workshop, by the formula in the migration header. */
export async function supplierBalances(env: AppEnv): Promise<SupplierBalance[]> {
  const db = env.DB;
  const [suppliers, purchases, production, paid] = await db.batch([
    db.prepare(`SELECT ${SUPPLIER_COLS} FROM suppliers ORDER BY is_active DESC, name COLLATE NOCASE`),
    db.prepare("SELECT supplier_id AS id, SUM(total) AS n FROM purchases WHERE supplier_id IS NOT NULL GROUP BY supplier_id"),
    db.prepare(
      `SELECT b.workshop_id AS id, SUM(b.labor_cost_per_piece * COALESCE(p.pieces, 0) + b.extra_cost) AS n
       FROM production_batches b
       LEFT JOIN (SELECT batch_id, SUM(received + defective) AS pieces FROM batch_outputs GROUP BY batch_id) p ON p.batch_id = b.id
       WHERE b.status = 'received' AND b.workshop_id IS NOT NULL
       GROUP BY b.workshop_id`,
    ),
    db.prepare("SELECT supplier_id AS id, SUM(amount) AS n FROM supplier_payments GROUP BY supplier_id"),
  ]);
  const sum = (r: D1Result<unknown>) => new Map((r.results as Array<{ id: string; n: number }>).map((x) => [x.id, Number(x.n) || 0]));
  const p = sum(purchases);
  const prod = sum(production);
  const pd = sum(paid);
  return (suppliers.results as SupplierRow[]).map((s) => {
    const purchasesTotal = p.get(s.id) ?? 0;
    const productionTotal = prod.get(s.id) ?? 0;
    const paidTotal = pd.get(s.id) ?? 0;
    return {
      ...s,
      is_active: s.is_active === 1,
      purchases: purchasesTotal,
      production: productionTotal,
      paid: paidTotal,
      owed: purchasesTotal + productionTotal - paidTotal,
    };
  });
}

export async function listPurchases(env: AppEnv, limit = 200): Promise<Purchase[]> {
  return all<Purchase>(
    env.DB,
    `SELECT p.id, p.number, p.day, p.total, p.note, p.supplier_id, s.name AS supplier_name
     FROM purchases p LEFT JOIN suppliers s ON s.id = p.supplier_id
     ORDER BY p.day DESC, p.number DESC LIMIT ?`,
    limit,
  );
}

export async function listSupplierPayments(env: AppEnv, supplierId: string, limit = 300): Promise<SupplierPayment[]> {
  return all<SupplierPayment>(
    env.DB,
    "SELECT id, day, amount, method, note, created_at FROM supplier_payments WHERE supplier_id = ? ORDER BY day DESC, created_at DESC LIMIT ?",
    supplierId,
    limit,
  );
}

const BATCH_SELECT = `SELECT b.id, b.number, b.status, b.workshop_id, s.name AS workshop_name,
    b.labor_cost_per_piece, b.extra_cost, b.sent_day, b.due_day, b.received_day, b.note, b.created_at,
    CASE WHEN b.status = 'draft'
      THEN (SELECT COALESCE(SUM(CAST(ROUND(bm.quantity * COALESCE(m.avg_cost, 0)) AS INTEGER)), 0)
            FROM batch_materials bm LEFT JOIN materials m ON m.id = bm.material_id WHERE bm.batch_id = b.id)
      ELSE b.material_cost END AS material_cost,
    (SELECT COALESCE(SUM(o.planned), 0) FROM batch_outputs o WHERE o.batch_id = b.id) AS planned,
    (SELECT COALESCE(SUM(o.received), 0) FROM batch_outputs o WHERE o.batch_id = b.id) AS received,
    (SELECT COALESCE(SUM(o.defective), 0) FROM batch_outputs o WHERE o.batch_id = b.id) AS defective
  FROM production_batches b LEFT JOIN suppliers s ON s.id = b.workshop_id`;

type BatchRow = Omit<Batch, "cost">;
const mapBatch = (r: BatchRow): Batch => ({ ...r, cost: batchCost(r) });

export async function listBatches(env: AppEnv, status?: BatchStatus, limit = 200): Promise<Batch[]> {
  const rows = status
    ? await all<BatchRow>(env.DB, `${BATCH_SELECT} WHERE b.status = ? ORDER BY b.created_at DESC LIMIT ?`, status, limit)
    : await all<BatchRow>(env.DB, `${BATCH_SELECT} ORDER BY b.created_at DESC LIMIT ?`, limit);
  return rows.map(mapBatch);
}

export async function batchCounts(env: AppEnv): Promise<Record<BatchStatus, number>> {
  const rows = await all<{ status: BatchStatus; n: number }>(env.DB, "SELECT status, COUNT(*) AS n FROM production_batches GROUP BY status");
  const out = { draft: 0, in_progress: 0, received: 0, cancelled: 0 };
  for (const r of rows) out[r.status] = r.n;
  return out;
}

/** One batch with its materials and outputs, or null. */
export async function getBatch(env: AppEnv, id: string) {
  const row = await first<BatchRow>(env.DB, `${BATCH_SELECT} WHERE b.id = ?`, id);
  if (!row) return null;
  const [materials, outputs] = await env.DB.batch([
    env.DB
      .prepare(
        `SELECT bm.id, bm.material_id, bm.label, bm.quantity, bm.unit_cost, m.stock AS stock, m.avg_cost AS avg_cost
         FROM batch_materials bm LEFT JOIN materials m ON m.id = bm.material_id WHERE bm.batch_id = ? ORDER BY bm.label COLLATE NOCASE`,
      )
      .bind(id),
    env.DB
      .prepare(
        "SELECT id, product_id, variant_id, label, planned, received, defective, unit_cost FROM batch_outputs WHERE batch_id = ? ORDER BY label COLLATE NOCASE",
      )
      .bind(id),
  ]);
  return {
    batch: mapBatch(row),
    materials: materials.results as BatchMaterial[],
    outputs: outputs.results as BatchOutput[],
  };
}

/** Every product and variant that can receive finished pieces. */
export async function outputChoices(env: AppEnv, locale: Locale): Promise<OutputChoice[]> {
  const [products, variants] = await env.DB.batch([
    env.DB.prepare("SELECT id, name, options, stock FROM products ORDER BY sort_order, created_at"),
    env.DB.prepare("SELECT id, product_id, combo, stock FROM product_variants ORDER BY combo"),
  ]);
  const byProduct = new Map<string, Array<{ id: string; combo: string; stock: number }>>();
  for (const v of variants.results as Array<{ id: string; product_id: string; combo: string; stock: number }>) {
    byProduct.set(v.product_id, [...(byProduct.get(v.product_id) ?? []), v]);
  }
  const out: OutputChoice[] = [];
  for (const p of products.results as Array<{ id: string; name: string; options: string; stock: number }>) {
    const name = pick(parseLocalized(p.name), locale) || p.id;
    const options = safeJson<ProductOption[]>(p.options, []);
    const vs = byProduct.get(p.id) ?? [];
    if (!vs.length) out.push({ key: `${p.id}|`, product_id: p.id, variant_id: null, label: name, stock: p.stock });
    for (const v of vs) {
      const extra = variantLabel({ options }, v.combo.split("|"), locale);
      out.push({
        key: `${p.id}|${v.id}`,
        product_id: p.id,
        variant_id: v.id,
        label: extra ? `${name} — ${extra}` : name,
        stock: v.stock,
      });
    }
  }
  return out;
}

// ───────── suppliers & materials ─────────

export async function saveSupplier(
  env: AppEnv,
  input: { id?: string; kind: SupplierKind; name: string; phone: string | null; note: string | null; is_active: boolean },
): Promise<Outcome> {
  const name = text(input.name);
  if (!name) return fail("name_required");
  if (!(SUPPLIER_KINDS as readonly string[]).includes(input.kind)) return fail("invalid");
  const values = [input.kind, name, text(input.phone), text(input.note), input.is_active ? 1 : 0] as const;
  if (input.id) {
    const res = await env.DB.prepare(
      "UPDATE suppliers SET kind = ?, name = ?, phone = ?, note = ?, is_active = ? WHERE id = ?",
    )
      .bind(...values, input.id)
      .run();
    if (!res.meta.changes) return fail("not_found");
    return { ok: true, id: input.id };
  }
  const id = uid();
  await env.DB.prepare(
    "INSERT INTO suppliers (id, kind, name, phone, note, is_active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(id, ...values, now())
    .run();
  return { ok: true, id };
}

export async function saveMaterial(
  env: AppEnv,
  input: { id?: string; name: string; unit: string; note: string | null; is_active: boolean },
): Promise<Outcome> {
  const name = text(input.name);
  if (!name) return fail("name_required");
  const unit = text(input.unit) ?? "m";
  if (input.id) {
    const res = await env.DB.prepare("UPDATE materials SET name = ?, unit = ?, note = ?, is_active = ? WHERE id = ?")
      .bind(name, unit, text(input.note), input.is_active ? 1 : 0, input.id)
      .run();
    if (!res.meta.changes) return fail("not_found");
    return { ok: true, id: input.id };
  }
  const id = uid();
  await env.DB.prepare(
    "INSERT INTO materials (id, name, unit, stock, avg_cost, note, is_active, created_at) VALUES (?, ?, ?, 0, 0, ?, ?, ?)",
  )
    .bind(id, name, unit, text(input.note), input.is_active ? 1 : 0, now())
    .run();
  return { ok: true, id };
}

// ───────── purchases ─────────

export type PurchaseDraft = {
  supplier_id: string;
  day: string;
  note: string | null;
  lines: Array<{ material_id: string; quantity: number; unit_cost: number }>;
};

/**
 * Record a purchase: stock goes up and each material's average cost is re-weighted. The purchase
 * is inventory, not an expense; it reaches the P&L as order cost when the pieces are sold.
 */
export async function createPurchase(env: AppEnv, adminId: string, input: PurchaseDraft): Promise<Outcome> {
  const db = env.DB;
  if (!isDay(input.day)) return fail("invalid_date");
  if (!(await first(db, "SELECT id FROM suppliers WHERE id = ?", input.supplier_id))) return fail("not_found");
  const lines = (input.lines ?? []).map((l) => ({ material_id: l.material_id, quantity: qty(l.quantity), unit_cost: whole(l.unit_cost) }));
  if (!lines.length) return fail("empty");
  const ids = new Set<string>();
  for (const l of lines) {
    if (!l.material_id || l.quantity <= 0) return fail("prod_invalid_quantity");
    if (ids.has(l.material_id)) return fail("prod_duplicate_line");
    ids.add(l.material_id);
  }

  const mats = await all<{ id: string; name: string; stock: number; avg_cost: number }>(
    db,
    `SELECT id, name, stock, avg_cost FROM materials WHERE id IN (${placeholders(lines.length)})`,
    ...lines.map((l) => l.material_id),
  );
  const byId = new Map(mats.map((m) => [m.id, m]));
  if (byId.size !== lines.length) return fail("prod_unknown_material");

  const id = uid();
  const rows = lines.map((l) => {
    const m = byId.get(l.material_id)!;
    return {
      id: uid(),
      material_id: l.material_id,
      label: m.name,
      quantity: l.quantity,
      unit_cost: l.unit_cost,
      line_total: Math.round(l.quantity * l.unit_cost),
      avg_cost: blend(m.stock, m.avg_cost, l.quantity, l.unit_cost),
    };
  });
  const total = rows.reduce((sum, r) => sum + r.line_total, 0);

  await db.batch([
    db
      .prepare(
        "INSERT INTO purchases (id, number, supplier_id, day, total, note, admin_id, created_at) VALUES (?, (SELECT COALESCE(MAX(number), 0) + 1 FROM purchases), ?, ?, ?, ?, ?, ?)",
      )
      .bind(id, input.supplier_id, input.day, total, text(input.note), adminId, now()),
    ...rows.map((r) =>
      db
        .prepare(
          "INSERT INTO purchase_lines (id, purchase_id, material_id, label, quantity, unit_cost, line_total) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(r.id, id, r.material_id, r.label, r.quantity, r.unit_cost, r.line_total),
    ),
    ...rows.map((r) =>
      db.prepare("UPDATE materials SET stock = ROUND(stock + ?, 3), avg_cost = ? WHERE id = ?").bind(r.quantity, r.avg_cost, r.material_id),
    ),
  ]);
  return { ok: true, id };
}

/**
 * Delete a purchase and take its quantities back out of stock. Refused when that would make stock
 * negative (the material was already sent to a workshop). The average cost is re-derived by
 * reversing the weighted average, which is exact unless materials were sent since the purchase.
 */
export async function deletePurchase(env: AppEnv, id: string): Promise<Outcome> {
  const db = env.DB;
  const purchase = await first<{ id: string }>(db, "SELECT id FROM purchases WHERE id = ?", id);
  if (!purchase) return fail("not_found");
  const lines = await all<{ material_id: string | null; quantity: number; unit_cost: number }>(
    db,
    "SELECT material_id, quantity, unit_cost FROM purchase_lines WHERE purchase_id = ?",
    id,
  );
  const linked = lines.filter((l): l is typeof l & { material_id: string } => !!l.material_id);
  const mats = linked.length
    ? await all<{ id: string; stock: number; avg_cost: number }>(
        db,
        `SELECT id, stock, avg_cost FROM materials WHERE id IN (${placeholders(linked.length)})`,
        ...linked.map((l) => l.material_id),
      )
    : [];
  const byId = new Map(mats.map((m) => [m.id, m]));

  const updates = linked.map((l) => {
    const m = byId.get(l.material_id);
    if (!m) return null;
    const q = qty(l.quantity);
    const remaining = qty(m.stock - q);
    if (remaining < -EPS) return { error: true as const };
    const avg = remaining > EPS ? Math.max(0, Math.round((m.stock * m.avg_cost - q * l.unit_cost) / remaining)) : m.avg_cost;
    return { error: false as const, id: m.id, q, avg };
  });
  if (updates.some((u) => u?.error)) return fail("prod_insufficient_stock");

  try {
    await db.batch([
      db.prepare("DELETE FROM purchase_lines WHERE purchase_id = ?").bind(id),
      db.prepare("DELETE FROM purchases WHERE id = ?").bind(id),
      ...updates.flatMap((u) =>
        u && !u.error
          ? [
              // NULL stock aborts the whole batch (NOT NULL), so a concurrent sale cannot push stock below zero
              db
                .prepare("UPDATE materials SET stock = CASE WHEN ROUND(stock - ?, 3) >= -0.0005 THEN ROUND(stock - ?, 3) ELSE NULL END, avg_cost = ? WHERE id = ?")
                .bind(u.q, u.q, u.avg, u.id),
            ]
          : [],
      ),
    ]);
  } catch (e) {
    console.error("deletePurchase failed", e);
    return fail("prod_conflict");
  }
  return { ok: true };
}

// ───────── batches ─────────

export async function createBatch(env: AppEnv, adminId: string): Promise<Outcome> {
  const id = uid();
  const t = now();
  await env.DB.prepare(
    "INSERT INTO production_batches (id, number, status, admin_id, created_at, updated_at) VALUES (?, (SELECT COALESCE(MAX(number), 0) + 1 FROM production_batches), 'draft', ?, ?, ?)",
  )
    .bind(id, adminId, t, t)
    .run();
  return { ok: true, id };
}

export type BatchDraft = {
  id: string;
  workshop_id: string | null;
  labor_cost_per_piece: number;
  extra_cost: number;
  due_day: string | null;
  note: string | null;
  materials: Array<{ material_id: string; quantity: number }>;
  outputs: Array<{ product_id: string; variant_id: string | null; planned: number }>;
};

/** Replace the content of a draft batch (workshop, prices, materials to send, planned outputs). */
export async function saveBatchDraft(env: AppEnv, adminId: string, input: BatchDraft): Promise<Outcome> {
  const db = env.DB;
  const batch = await first<{ status: BatchStatus }>(db, "SELECT status FROM production_batches WHERE id = ?", input.id);
  if (!batch) return fail("not_found");
  if (batch.status !== "draft") return fail("prod_not_draft");
  if (input.due_day && !isDay(input.due_day)) return fail("invalid_date");
  if (input.workshop_id && !(await first(db, "SELECT id FROM suppliers WHERE id = ?", input.workshop_id))) return fail("not_found");

  // materials: one line per material, quantities above zero
  const wanted = new Map<string, number>();
  for (const m of input.materials ?? []) {
    const q = qty(m.quantity);
    if (!m.material_id || q <= 0) return fail("prod_invalid_quantity");
    if (wanted.has(m.material_id)) return fail("prod_duplicate_line");
    wanted.set(m.material_id, q);
  }
  const mats = wanted.size
    ? await all<{ id: string; name: string }>(db, `SELECT id, name FROM materials WHERE id IN (${placeholders(wanted.size)})`, ...wanted.keys())
    : [];
  if (mats.length !== wanted.size) return fail("not_found");
  const matName = new Map(mats.map((m) => [m.id, m.name]));

  // outputs: products or variants, pieces as whole numbers
  const choices = await outputChoices(env, (await getSettings(env)).defaultLocale);
  const choiceByKey = new Map(choices.map((c) => [c.key, c]));
  const outKeys = new Set<string>();
  const outputs: Array<{ choice: OutputChoice; planned: number }> = [];
  for (const o of input.outputs ?? []) {
    const key = `${o.product_id}|${o.variant_id ?? ""}`;
    const choice = choiceByKey.get(key);
    if (!choice) return fail("not_found");
    if (outKeys.has(key)) return fail("prod_duplicate_line");
    outKeys.add(key);
    outputs.push({ choice, planned: whole(o.planned) });
  }

  const labor = whole(input.labor_cost_per_piece);
  const extra = whole(input.extra_cost);
  try {
    await db.batch([
      // NULL status aborts when the batch was sent in the meantime
      db
        .prepare(
          "UPDATE production_batches SET status = CASE WHEN status = 'draft' THEN 'draft' ELSE NULL END, workshop_id = ?, labor_cost_per_piece = ?, extra_cost = ?, due_day = ?, note = ?, admin_id = ?, updated_at = ? WHERE id = ?",
        )
        .bind(input.workshop_id, labor, extra, input.due_day || null, text(input.note), adminId, now(), input.id),
      db.prepare("DELETE FROM batch_materials WHERE batch_id = ?").bind(input.id),
      db.prepare("DELETE FROM batch_outputs WHERE batch_id = ?").bind(input.id),
      ...[...wanted].map(([materialId, q]) =>
        db
          .prepare("INSERT INTO batch_materials (id, batch_id, material_id, label, quantity, unit_cost) VALUES (?, ?, ?, ?, ?, 0)")
          .bind(uid(), input.id, materialId, matName.get(materialId)!, q),
      ),
      ...outputs.map(({ choice, planned }) =>
        db
          .prepare(
            "INSERT INTO batch_outputs (id, batch_id, product_id, variant_id, label, planned, received, defective, unit_cost) VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0)",
          )
          .bind(uid(), input.id, choice.product_id, choice.variant_id, choice.label, planned),
      ),
    ]);
  } catch (e) {
    console.error("saveBatchDraft failed", e);
    return fail("prod_conflict");
  }
  return { ok: true, id: input.id };
}

/**
 * Draft → in progress. Takes the materials out of stock and snapshots their average cost. Refused
 * when a material is short or the batch has no outputs.
 */
export async function sendBatch(env: AppEnv, adminId: string, id: string): Promise<Outcome> {
  const db = env.DB;
  const batch = await first<{ status: BatchStatus }>(db, "SELECT status FROM production_batches WHERE id = ?", id);
  if (!batch) return fail("not_found");
  if (batch.status !== "draft") return fail("prod_not_draft");
  const outputCount = await first<{ n: number }>(db, "SELECT COUNT(*) AS n FROM batch_outputs WHERE batch_id = ?", id);
  if (!outputCount?.n) return fail("prod_no_outputs");

  const lines = await all<{ id: string; material_id: string | null; quantity: number }>(
    db,
    "SELECT id, material_id, quantity FROM batch_materials WHERE batch_id = ?",
    id,
  );
  if (lines.some((l) => !l.material_id)) return fail("prod_unknown_material");
  const mats = lines.length
    ? await all<{ id: string; stock: number; avg_cost: number }>(
        db,
        `SELECT id, stock, avg_cost FROM materials WHERE id IN (${placeholders(lines.length)})`,
        ...lines.map((l) => l.material_id!),
      )
    : [];
  const byId = new Map(mats.map((m) => [m.id, m]));

  let materialCost = 0;
  const plan = lines.map((l) => {
    const m = byId.get(l.material_id!);
    if (!m) return null;
    const q = qty(l.quantity);
    if (qty(m.stock) + EPS < q) return { short: true as const };
    const unit = m.avg_cost;
    materialCost += Math.round(q * unit);
    return { short: false as const, line: l.id, material: m.id, q, unit };
  });
  if (plan.some((p) => p?.short)) return fail("prod_insufficient_stock");
  if (plan.some((p) => p == null)) return fail("prod_unknown_material");
  const steps = plan as Array<{ short: false; line: string; material: string; q: number; unit: number }>;

  try {
    await db.batch([
      db
        .prepare(
          "UPDATE production_batches SET status = CASE WHEN status = 'draft' THEN 'in_progress' ELSE NULL END, sent_day = ?, material_cost = ?, admin_id = ?, updated_at = ? WHERE id = ?",
        )
        .bind(await storeToday(env), materialCost, adminId, now(), id),
      ...steps.map((s) => db.prepare("UPDATE batch_materials SET unit_cost = ? WHERE id = ?").bind(s.unit, s.line)),
      ...steps.map((s) =>
        db
          .prepare("UPDATE materials SET stock = CASE WHEN ROUND(stock - ?, 3) >= -0.0005 THEN ROUND(stock - ?, 3) ELSE NULL END WHERE id = ?")
          .bind(s.q, s.q, s.material),
      ),
    ]);
  } catch (e) {
    console.error("sendBatch failed", e);
    return fail("prod_conflict");
  }
  return { ok: true, id };
}

export type ReceiveInput = {
  id: string;
  received_day?: string;
  outputs: Array<{ id: string; received: number; defective: number }>;
};

/**
 * In progress → received. Good pieces go into product/variant stock, and the cost price is
 * re-weighted. Unit cost = (material cost + labour per piece × pieces + extra) / good pieces, the
 * same for every output of the batch. Defective pieces are paid for but not added to stock.
 */
export async function receiveBatch(env: AppEnv, adminId: string, input: ReceiveInput): Promise<Outcome> {
  const db = env.DB;
  const batch = await first<{ status: BatchStatus; labor_cost_per_piece: number; extra_cost: number; material_cost: number }>(
    db,
    "SELECT status, labor_cost_per_piece, extra_cost, material_cost FROM production_batches WHERE id = ?",
    input.id,
  );
  if (!batch) return fail("not_found");
  if (batch.status !== "in_progress") return fail("prod_not_in_progress");
  const day = input.received_day ?? (await storeToday(env));
  if (!isDay(day)) return fail("invalid_date");

  const outputs = await all<{ id: string; product_id: string | null; variant_id: string | null; label: string }>(
    db,
    "SELECT id, product_id, variant_id, label FROM batch_outputs WHERE batch_id = ?",
    input.id,
  );
  const given = new Map((input.outputs ?? []).map((o) => [o.id, { received: whole(o.received), defective: whole(o.defective) }]));
  const rows = outputs.map((o) => ({ ...o, ...(given.get(o.id) ?? { received: 0, defective: 0 }) }));
  if (given.size && [...given.keys()].some((k) => !outputs.some((o) => o.id === k))) return fail("not_found");

  const good = rows.reduce((s, r) => s + r.received, 0);
  const pieces = rows.reduce((s, r) => s + r.received + r.defective, 0);
  if (good <= 0) return fail("prod_nothing_received");
  const total = batch.material_cost + batch.labor_cost_per_piece * pieces + batch.extra_cost;
  const unit = Math.round(total / good);

  // current stock and cost of every target, to re-weight the cost price
  const variantIds = rows.filter((r) => r.variant_id).map((r) => r.variant_id!);
  const productIds = rows.filter((r) => !r.variant_id && r.product_id).map((r) => r.product_id!);
  const variants = variantIds.length
    ? await all<{ id: string; stock: number; cost_price: number | null; product_cost: number }>(
        db,
        `SELECT v.id, v.stock, v.cost_price, p.cost_price AS product_cost FROM product_variants v JOIN products p ON p.id = v.product_id WHERE v.id IN (${placeholders(variantIds.length)})`,
        ...variantIds,
      )
    : [];
  const products = productIds.length
    ? await all<{ id: string; stock: number; cost_price: number }>(
        db,
        `SELECT id, stock, cost_price FROM products WHERE id IN (${placeholders(productIds.length)})`,
        ...productIds,
      )
    : [];
  const vById = new Map(variants.map((v) => [v.id, v]));
  const pById = new Map(products.map((p) => [p.id, p]));

  const stockSteps: D1PreparedStatement[] = [];
  let touched = false;
  for (const r of rows) {
    if (r.received <= 0) continue;
    if (r.variant_id) {
      const v = vById.get(r.variant_id);
      if (!v) continue;
      touched = true;
      const cost = blend(v.stock, v.cost_price ?? v.product_cost, r.received, unit);
      stockSteps.push(db.prepare("UPDATE product_variants SET stock = stock + ?, cost_price = ? WHERE id = ?").bind(r.received, cost, r.variant_id));
    } else if (r.product_id) {
      const p = pById.get(r.product_id);
      if (!p) continue;
      touched = true;
      const cost = blend(p.stock, p.cost_price, r.received, unit);
      stockSteps.push(db.prepare("UPDATE products SET stock = stock + ?, cost_price = ?, updated_at = ? WHERE id = ?").bind(r.received, cost, now(), r.product_id));
    }
  }

  try {
    await db.batch([
      db
        .prepare(
          "UPDATE production_batches SET status = CASE WHEN status = 'in_progress' THEN 'received' ELSE NULL END, received_day = ?, admin_id = ?, updated_at = ? WHERE id = ?",
        )
        .bind(day, adminId, now(), input.id),
      ...rows.map((r) =>
        db.prepare("UPDATE batch_outputs SET received = ?, defective = ?, unit_cost = ? WHERE id = ?").bind(r.received, r.defective, unit, r.id),
      ),
      ...stockSteps,
    ]);
  } catch (e) {
    console.error("receiveBatch failed", e);
    return fail("prod_conflict");
  }
  if (touched) await bump(env, "catalog");
  return { ok: true, id: input.id };
}

/**
 * Draft or in progress → cancelled. Materials sent to the workshop go back into stock. Nothing is
 * owed for a cancelled batch.
 */
export async function cancelBatch(env: AppEnv, id: string): Promise<Outcome> {
  const db = env.DB;
  const batch = await first<{ status: BatchStatus }>(db, "SELECT status FROM production_batches WHERE id = ?", id);
  if (!batch) return fail("not_found");
  if (batch.status !== "draft" && batch.status !== "in_progress") return fail("prod_not_cancellable");
  const from = batch.status;
  const lines =
    from === "in_progress"
      ? await all<{ material_id: string; quantity: number }>(
          db,
          "SELECT material_id, quantity FROM batch_materials WHERE batch_id = ? AND material_id IS NOT NULL",
          id,
        )
      : [];
  try {
    await db.batch([
      db
        .prepare("UPDATE production_batches SET status = CASE WHEN status = ? THEN 'cancelled' ELSE NULL END, updated_at = ? WHERE id = ?")
        .bind(from, now(), id),
      ...lines.map((l) => db.prepare("UPDATE materials SET stock = ROUND(stock + ?, 3) WHERE id = ?").bind(qty(l.quantity), l.material_id)),
    ]);
  } catch (e) {
    console.error("cancelBatch failed", e);
    return fail("prod_conflict");
  }
  return { ok: true, id };
}

// ───────── supplier payments ─────────

export async function recordSupplierPayment(
  env: AppEnv,
  adminId: string,
  input: { supplier_id: string; day: string; amount: number; method: PaymentMethod; note: string | null },
): Promise<Outcome> {
  if (!isDay(input.day)) return fail("invalid_date");
  const amount = whole(input.amount);
  if (amount <= 0) return fail("invalid_amount");
  if (!(PAYMENT_METHODS as readonly string[]).includes(input.method)) return fail("invalid");
  if (!(await first(env.DB, "SELECT id FROM suppliers WHERE id = ?", input.supplier_id))) return fail("not_found");
  const id = uid();
  await env.DB.prepare(
    "INSERT INTO supplier_payments (id, supplier_id, day, amount, method, note, admin_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(id, input.supplier_id, input.day, amount, input.method, text(input.note), adminId, now())
    .run();
  return { ok: true, id };
}
