/**
 * Our side of the courier integration (ZR Express, new platform or legacy Procolis): account settings, sending orders, reading
 * parcel states back into the order flow, importing fees. Credentials are read here only and
 * never leave the server (the browser gets `courierView`).
 */
import { SEND_LIMIT, TERMINAL_STATUSES, type CourierApi, type CourierStatus, type HubView, type SendInfo, type ParcelFilter, type ShipmentEventView, type ShipmentView } from "../couriers";
import { can, type Subject } from "../permissions";
import { safeJson } from "../utils";
import { bump } from "./cache.server";
import { all, bool, first, int, now, placeholders, run, uid, type AppEnv } from "./db.server";
import { CourierError, driverFor, type CourierHub, type Credentials, type Rate, type TrackResult } from "./couriers/drivers.server";
import { ownsOrder, setOrderStatus, SYSTEM_ACTOR, type Actor } from "./orders.server";

export const COURIER = "zrexpress";
/** Parcels per sync run: four courier calls, which keeps a run inside the Workers subrequest budget. */
const SYNC_LIMIT = 200;
const TRACK_CHUNK = 50;
const WILAYA_MAX = 58;
/** D1 statements per batch in a sync run. */
const STMT_CHUNK = 40;

/** A failure we report to the screen as `error.<code>` (never a 500). */
export class ShipError extends Error {
  constructor(
    public code: string,
    public detail?: string,
  ) {
    super(code);
  }
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

// ───────── account ─────────

export type CourierSettings = {
  api: CourierApi;
  /** New platform: secret key and tenant id. */
  secretKey: string;
  tenantId: string;
  /** Legacy Procolis token and key. */
  token: string;
  key: string;
  enabled: boolean;
  autoSync: boolean;
  /** New platform: create parcels already in "ready to dispatch" (no manual step in ZR's dashboard). */
  readyToDispatch: boolean;
};
type Stored = { zrexpress?: Partial<CourierSettings> };

const text = (v: unknown) => (typeof v === "string" ? v.trim().slice(0, 500) : "");

/** Full account, credentials included. Server-side only. Old configs (token + key only) load as Procolis. */
export async function getCourierConfig(env: AppEnv): Promise<CourierSettings> {
  const row = await first<{ value: string }>(env.DB, "SELECT value FROM settings WHERE key = 'courier'");
  const z = safeJson<Stored>(row?.value, {}).zrexpress ?? {};
  const c = {
    secretKey: text(z.secretKey),
    tenantId: text(z.tenantId),
    token: text(z.token),
    key: text(z.key),
  };
  const api: CourierApi = z.api === "zr" || z.api === "procolis" ? z.api : c.token && c.key && !c.secretKey ? "procolis" : "zr";
  return { api, ...c, enabled: z.enabled === true, autoSync: z.autoSync === true, readyToDispatch: z.readyToDispatch !== false };
}

/** Save the account. An empty secret keeps the stored one (the fields are write-only). */
export async function saveCourierConfig(
  env: AppEnv,
  input: { api?: unknown; secretKey?: unknown; tenantId?: unknown; token?: unknown; key?: unknown; enabled?: unknown; autoSync?: unknown; readyToDispatch?: unknown },
) {
  const cur = await getCourierConfig(env);
  const next: CourierSettings = {
    api: input.api === "procolis" ? "procolis" : input.api === "zr" ? "zr" : cur.api,
    secretKey: text(input.secretKey) || cur.secretKey,
    tenantId: text(input.tenantId) || cur.tenantId,
    token: text(input.token) || cur.token,
    key: text(input.key) || cur.key,
    enabled: input.enabled === true,
    autoSync: input.autoSync === true,
    readyToDispatch: input.readyToDispatch !== false,
  };
  await run(
    env.DB,
    `INSERT INTO settings (key, value, updated_at) VALUES ('courier', ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    JSON.stringify({ zrexpress: next }),
    now(),
  );
}

const hint = (v: string) => (v ? `…${v.slice(-4)}` : "");

/** What the browser may see: never a secret, only the last 4 characters. */
export type CourierView = {
  api: CourierApi;
  configured: boolean;
  enabled: boolean;
  autoSync: boolean;
  readyToDispatch: boolean;
  secretHint: string;
  tenantHint: string;
  tokenHint: string;
  keyHint: string;
};

const zrCreds = (c: CourierSettings): Credentials | null =>
  c.secretKey && c.tenantId ? { secretKey: c.secretKey, tenantId: c.tenantId, readyToDispatch: c.readyToDispatch ? "1" : "0" } : null;
const procolisCreds = (c: CourierSettings): Credentials | null => (c.token && c.key ? { token: c.token, key: c.key } : null);
/** Credentials of the platform selected for new parcels. */
const primaryCreds = (c: CourierSettings) => (c.api === "zr" ? zrCreds(c) : procolisCreds(c));

export async function courierView(env: AppEnv): Promise<CourierView> {
  const c = await getCourierConfig(env);
  return {
    api: c.api,
    configured: !!primaryCreds(c),
    enabled: c.enabled,
    autoSync: c.autoSync,
    readyToDispatch: c.readyToDispatch,
    secretHint: hint(c.secretKey),
    tenantHint: hint(c.tenantId),
    tokenHint: hint(c.token),
    keyHint: hint(c.key),
  };
}

/** Credentials for sending: the selected platform must be set up and switched on. */
async function activeAccount(env: AppEnv): Promise<{ cfg: CourierSettings; creds: Credentials }> {
  const cfg = await getCourierConfig(env);
  const creds = primaryCreds(cfg);
  if (!creds || !cfg.enabled) throw new ShipError("ship_not_configured");
  return { cfg, creds };
}

/** Credentials for testing and importing fees: the account only has to be filled in. */
async function savedCredentials(env: AppEnv): Promise<{ cfg: CourierSettings; creds: Credentials }> {
  const cfg = await getCourierConfig(env);
  const creds = primaryCreds(cfg);
  if (!creds) throw new ShipError("ship_not_configured");
  return { cfg, creds };
}

// ───────── territories (new platform) ─────────

type TerritoryRow = { id: string; kind: "wilaya" | "commune"; wilaya_code: number | null; name: string; parent_id: string | null };

/**
 * Refresh courier_territories from ZR: wilayas keyed by their code (the wilaya number; a code
 * outside 1..58 is matched to our regions by name), communes by their parent wilaya.
 */
export async function syncTerritories(env: AppEnv, creds?: Credentials): Promise<{ wilayas: number; communes: number }> {
  const c = creds ?? (await savedCredentials(env)).creds;
  const driver = driverFor(COURIER, "zr");
  let list;
  try {
    list = await driver.territories!(c);
  } catch (e) {
    throw new ShipError("ship_courier", errorText(e));
  }
  const regionRows = await all<{ code: string | null; name: string }>(env.DB, "SELECT code, name FROM regions");
  const byName = new Map<string, number>();
  for (const r of regionRows) {
    const n = wilayaNumber(r.code);
    if (n) for (const v of Object.values(safeJson<Record<string, string>>(r.name, {}))) if (v) byName.set(norm(v), n);
  }
  const wilayaCode = new Map<string, number>();
  for (const t of list) {
    if (t.kind !== "wilaya") continue;
    const n = wilayaNumber(String(t.code)) ?? byName.get(norm(t.name)) ?? (t.nameAr ? byName.get(norm(t.nameAr)) : undefined);
    if (n) wilayaCode.set(t.id, n);
  }
  const stmts = list
    .map((t) => ({ t, code: t.kind === "wilaya" ? (wilayaCode.get(t.id) ?? null) : t.parentId ? (wilayaCode.get(t.parentId) ?? null) : null }))
    .filter((x) => x.code !== null)
    .map(({ t, code }) =>
      env.DB.prepare(
        `INSERT INTO courier_territories (courier, id, kind, wilaya_code, name, parent_id) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(courier, id) DO UPDATE SET kind = excluded.kind, wilaya_code = excluded.wilaya_code, name = excluded.name, parent_id = excluded.parent_id`,
      ).bind(COURIER, t.id, t.kind, code, t.name, t.parentId),
    );
  for (let i = 0; i < stmts.length; i += 100) await env.DB.batch(stmts.slice(i, i + 100));
  return { wilayas: wilayaCode.size, communes: stmts.length - wilayaCode.size };
}

/** Wilaya and commune ids for the wilayas given. Syncs once when the table is empty. */
async function loadTerritories(env: AppEnv, creds: Credentials, wilayas: number[]) {
  const have = await first<{ n: number }>(env.DB, "SELECT COUNT(*) AS n FROM courier_territories WHERE courier = ?", COURIER);
  if (!have?.n) await syncTerritories(env, creds);
  const rows = wilayas.length
    ? await all<TerritoryRow>(
        env.DB,
        `SELECT id, kind, wilaya_code, name, parent_id FROM courier_territories WHERE courier = ? AND wilaya_code IN (${placeholders(wilayas.length)})`,
        COURIER,
        ...wilayas,
      )
    : [];
  return {
    wilayaId: new Map(rows.filter((r) => r.kind === "wilaya").map((r) => [r.wilaya_code as number, r.id])),
    communesOf: (code: number) => rows.filter((r) => r.kind === "commune" && r.wilaya_code === code),
  };
}

// ───────── communes ─────────

/**
 * A commune name reduced for comparison: case, accents and punctuation dropped, and the Arabic
 * spellings customers actually type folded together (hamza forms, ى/ي, ة/ه, harakat, tatweel).
 */
const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ؤ/g, "و")
    .replace(/[ىئ]/g, "ي")
    .replace(/ة/g, "ه")
    .normalize("NFKD")
    .replace(/[\u0300-\u036F]/g, "")
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[^a-z0-9؀-ۿ]/g, "");

/** The same, without a leading article (El/Al/Es/Ech..., ال) so "El Bayadh" meets "Bayadh". */
const bare = (s: string) => {
  const n = norm(s);
  const ar = n.replace(/^ال/, "");
  if (ar !== n) return ar;
  const m = s.trim().toLowerCase().match(/^(el|al|es|ech|ez|ed|er|et|en)[\s'-]+/);
  return m ? norm(s.trim().slice(m[0].length)) : n;
};

/** True when two names are the same commune, allowing for articles. */
const same = (a: string, b: string) => norm(a) === norm(b) || bare(a) === bare(b);

function distance(a: string, b: string) {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return dp[a.length][b.length];
}

/**
 * The commune spelled the way the courier expects it. Misspelt communes are the first cause of
 * stranded parcels, so an unknown name is refused with suggestions instead of being sent. An empty
 * list (no official communes loaded for that wilaya) accepts the name as it is.
 */
export function courierCommune(list: { name: string; name_ar: string | null }[], name: string): { commune: string } | { suggestions: string[] } {
  if (!list.length) return { commune: name };
  const n = norm(name);
  const hit = list.find((c) => same(c.name, name) || (c.name_ar != null && same(c.name_ar, name)));
  if (hit) return { commune: hit.name };
  // Compared in the script the customer wrote: Arabic input against Arabic names.
  const suggestions = list
    .map((c) => ({ name: c.name, d: Math.min(distance(n, norm(c.name)), c.name_ar ? distance(n, norm(c.name_ar)) : Infinity) }))
    .sort((a, b) => a.d - b.d)
    .slice(0, 3)
    .map((x) => x.name);
  return { suggestions };
}

/**
 * The ZR commune for an order's commune. The name is compared as written and through our own
 * commune list (which links the Arabic and Latin spellings). Unknown names come back with suggestions.
 */
export function zrCommune<T extends { name: string }>(
  zr: T[],
  ours: { name: string; name_ar: string | null }[],
  name: string,
): { commune: T } | { suggestions: string[] } {
  const mine = ours.find((c) => same(c.name, name) || (c.name_ar != null && same(c.name_ar, name)));
  const wanted = [name, ...(mine ? [mine.name] : [])];
  const hit = zr.find((c) => wanted.some((w) => same(c.name, w)));
  if (hit) return { commune: hit };
  if (mine) {
    // Known to us but spelt differently at ZR: suggest ZR's closest names.
    const r = courierCommune(zr.map((c) => ({ name: c.name, name_ar: null })), mine.name);
    return "suggestions" in r ? r : { suggestions: [] };
  }
  // Unknown to us too: suggest from our list (it has the Arabic names), shown as ZR spells them.
  const r = courierCommune(ours.length ? ours : zr.map((c) => ({ name: c.name, name_ar: null })), name);
  return "suggestions" in r ? r : { suggestions: [] };
}

const wilayaNumber = (code: string | null | undefined) => {
  const n = Number(code);
  return Number.isInteger(n) && n >= 1 && n <= WILAYA_MAX ? n : null;
};

// ───────── sending ─────────

export type SendFailure = { id: string; number: number | null; error: string; detail?: string };
export type SendResult = { sent: { id: string; number: number; tracking: string }[]; failed: SendFailure[] };

type OrderRow = {
  id: string;
  number: number;
  status: string;
  customer_name: string;
  customer_phone: string;
  region_id: string | null;
  region_name: string;
  commune: string | null;
  address: string | null;
  shipping_type: string;
  total: number;
  customer_note: string | null;
  assigned_to: string | null;
};
type RegionRow = { id: string; code: string | null; courier_home_fee: number | null; courier_desk_fee: number | null; courier_return_fee: number | null };

/** ZR refuses parcels collecting more than this (DZD). */
const ZR_MAX_AMOUNT = 150_000;

/** The hub for a stop-desk order: the only one in the wilaya, or the only one in the commune. */
function pickHub(hubs: CourierHub[], wilayaId: string, communeId: string | null): CourierHub | null {
  const inWilaya = hubs.filter((h) => h.wilayaId === wilayaId);
  if (inWilaya.length === 1) return inWilaya[0];
  const inCommune = communeId ? inWilaya.filter((h) => h.communeId === communeId) : [];
  return inCommune.length === 1 ? inCommune[0] : null;
}

/**
 * Create one parcel per order at the courier. Each order is checked and sent on its own: one bad
 * order never blocks the others, and every failure is returned with its reason.
 * `opts.hubs` maps an order id to the pickup point chosen for it (new platform, stop-desk orders).
 * Throws ShipError only when the account is not set up.
 */
export async function sendOrders(env: AppEnv, orderIds: string[], actor: Actor, opts: { hubs?: Record<string, string> } = {}): Promise<SendResult> {
  const { cfg, creds } = await activeAccount(env);
  const zr = cfg.api === "zr";
  const ids = [...new Set(orderIds.map(String))];
  const batch = ids.slice(0, SEND_LIMIT);
  const result: SendResult = { sent: [], failed: ids.slice(SEND_LIMIT).map((id) => ({ id, number: null, error: "ship_batch_limit" })) };
  if (!batch.length) return result;

  const db = env.DB;
  const ph = placeholders(batch.length);
  const orders = await all<OrderRow>(
    db,
    `SELECT id, number, status, customer_name, customer_phone, region_id, region_name, commune, address, shipping_type, total, customer_note, assigned_to
     FROM orders WHERE id IN (${ph})`,
    ...batch,
  );
  const regionIds = [...new Set(orders.map((o) => o.region_id).filter((v): v is string => !!v))];
  const regions = regionIds.length
    ? await all<RegionRow>(
        db,
        `SELECT id, code, courier_home_fee, courier_desk_fee, courier_return_fee FROM regions WHERE id IN (${placeholders(regionIds.length)})`,
        ...regionIds,
      )
    : [];
  const regionOf = new Map(regions.map((r) => [r.id, r]));
  const wilayas = [...new Set(regions.map((r) => wilayaNumber(r.code)).filter((v): v is number => v !== null))];
  // Communes are one query for every wilaya in the batch; an empty table accepts names as they are.
  const communeRows = wilayas.length
    ? await all<{ wilaya_code: number; name: string; name_ar: string | null }>(
        db,
        `SELECT wilaya_code, name, name_ar FROM communes WHERE wilaya_code IN (${placeholders(wilayas.length)}) ORDER BY id`,
        ...wilayas,
      )
    : [];
  const communesOf = new Map<number, { name: string; name_ar: string | null }[]>();
  for (const c of communeRows) communesOf.set(c.wilaya_code, [...(communesOf.get(c.wilaya_code) ?? []), c]);
  const items = await all<{ order_id: string; name: string; variant_label: string | null; unit_price: number; quantity: number }>(
    db,
    `SELECT order_id, name, variant_label, unit_price, quantity FROM order_items WHERE order_id IN (${ph})`,
    ...batch,
  );
  const busy = new Set(
    (await all<{ order_id: string }>(db, `SELECT order_id FROM shipments WHERE is_active = 1 AND tracking IS NOT NULL AND order_id IN (${ph})`, ...batch)).map(
      (r) => r.order_id,
    ),
  );
  // Earlier (cancelled) parcels of an order: ZR wants a unique external id per parcel.
  const before = new Map(
    (await all<{ order_id: string; n: number }>(db, `SELECT order_id, COUNT(*) AS n FROM shipments WHERE order_id IN (${ph}) GROUP BY order_id`, ...batch)).map((r) => [r.order_id, r.n]),
  );

  const driver = driverFor(COURIER, cfg.api);
  const terr = zr ? await loadTerritories(env, creds, wilayas) : null;
  let hubs: CourierHub[] | null = null;
  let hubsError = "";

  for (const id of batch) {
    const o = orders.find((x) => x.id === id);
    if (!o) {
      result.failed.push({ id, number: null, error: "ship_not_found" });
      continue;
    }
    const fail = (error: string, detail?: string) => result.failed.push({ id, number: o.number, error, detail });
    if (!ownsOrder(actor, o.assigned_to)) {
      fail("ship_forbidden");
      continue;
    }
    if (o.status !== "confirmed") {
      fail("ship_status");
      continue;
    }
    if (busy.has(id)) {
      fail("ship_active");
      continue;
    }
    const region = regionOf.get(o.region_id ?? "");
    const wilaya = wilayaNumber(region?.code);
    if (!region || !wilaya) {
      fail("ship_no_wilaya");
      continue;
    }
    if (!o.commune?.trim()) {
      fail("ship_no_commune");
      continue;
    }

    const stopDesk = o.shipping_type === "desk";
    const amount = Math.round(o.total / 100);
    const lines = items.filter((i) => i.order_id === id);
    const label = (l: (typeof lines)[number]) => `${l.name}${l.variant_label ? ` (${l.variant_label})` : ""}`;
    const products = lines.map((l) => `${Number(l.quantity)}× ${label(l)}`).join(", ");
    const base = {
      customerName: o.customer_name,
      phone: o.customer_phone,
      wilayaId: wilaya,
      wilayaName: o.region_name,
      address: o.address ?? "",
      products,
      quantity: lines.reduce((a, l) => a + Number(l.quantity), 0),
      amount,
      stopDesk,
      note: o.customer_note,
    };
    let request;
    if (zr && terr) {
      const wilayaTerritory = terr.wilayaId.get(wilaya);
      if (!wilayaTerritory) {
        fail("ship_unknown_wilaya");
        continue;
      }
      const match = zrCommune(terr.communesOf(wilaya), communesOf.get(wilaya) ?? [], o.commune.trim());
      if ("suggestions" in match) {
        fail("ship_unknown_commune", match.suggestions.join(", "));
        continue;
      }
      if (amount > ZR_MAX_AMOUNT) {
        fail("ship_amount_limit");
        continue;
      }
      let hubId: string | null = null;
      if (stopDesk) {
        if (!hubs && !hubsError) {
          try {
            hubs = await driver.hubs!(creds);
          } catch (e) {
            hubsError = errorText(e);
          }
        }
        if (!hubs) {
          fail("ship_courier", hubsError);
          continue;
        }
        const inWilaya = hubs.filter((h) => h.wilayaId === wilayaTerritory);
        const chosen = opts.hubs?.[id];
        const hub = chosen ? inWilaya.find((h) => h.id === chosen) : pickHub(hubs, wilayaTerritory, match.commune.id);
        if (!hub) {
          if (inWilaya.length) fail("ship_pick_hub", inWilaya.map((h) => h.name).join(", "));
          else fail("ship_no_hub");
          continue;
        }
        hubId = hub.id;
      }
      const n = before.get(id) ?? 0;
      request = {
        ...base,
        reference: String(o.number),
        externalId: n ? `${o.number}-${n + 1}` : String(o.number),
        commune: match.commune.name,
        cityTerritoryId: wilayaTerritory,
        districtTerritoryId: match.commune.id,
        hubId,
        items: lines.map((l) => ({ name: label(l), unitPrice: Math.round(l.unit_price) / 100, quantity: Number(l.quantity) })),
      };
    } else {
      const match = courierCommune(communesOf.get(wilaya) ?? [], o.commune.trim());
      if ("suggestions" in match) {
        fail("ship_unknown_commune", match.suggestions.join(", "));
        continue;
      }
      request = { ...base, reference: String(o.number), commune: match.commune };
    }

    const fee = stopDesk ? region.courier_desk_fee : region.courier_home_fee;
    let tracking: string;
    let ref: string | null = null;
    try {
      const r = await driver.create(creds, request);
      tracking = r.tracking;
      ref = r.ref ?? null;
    } catch (e) {
      fail("ship_courier", errorText(e));
      continue;
    }

    // The courier has the parcel now: record it in one transaction, and say so if that fails.
    const t = now();
    const shipmentId = uid();
    try {
      await db.batch([
        db
          .prepare(
            `INSERT INTO shipments (id, order_id, courier, tracking, courier_ref, state, raw_status, cod_amount, fee, return_fee, stop_desk, error, is_active, synced_at, admin_id, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 'created', 'created', ?, ?, ?, ?, NULL, 1, ?, ?, ?, ?)`,
          )
          .bind(shipmentId, o.id, COURIER, tracking, ref, o.total, fee ?? null, region.courier_return_fee ?? null, int(stopDesk), t, actor.id, t, t),
        db
          .prepare("INSERT INTO shipment_events (id, shipment_id, at, raw, state, place, source) VALUES (?, ?, ?, 'created', 'created', NULL, 'send')")
          .bind(uid(), shipmentId, t),
        db
          .prepare("INSERT INTO order_events (id, order_id, type, note, admin_id, created_at) VALUES (?, ?, 'courier', ?, ?, ?)")
          .bind(uid(), o.id, `ZR Express: ${tracking}`, actor.id, t),
        db.prepare("UPDATE orders SET courier_fee = ?, updated_at = ? WHERE id = ?").bind(fee ?? null, t, o.id),
      ]);
    } catch {
      fail("ship_saved_failed", ref ? `${tracking} (${ref})` : tracking);
      continue;
    }
    result.sent.push({ id, number: o.number, tracking });
  }
  return result;
}

/**
 * What the courier panel needs for one order: the platform and, for a stop-desk order on the new
 * platform, the pickup points of its wilaya (with the one picked automatically, if any).
 */
export async function sendInfo(env: AppEnv, orderId: string): Promise<SendInfo> {
  const cfg = await getCourierConfig(env);
  const info: SendInfo = { api: cfg.api, desk: false, hubs: [], suggested: null };
  const o = await first<{ shipping_type: string; code: string | null; commune: string | null }>(
    env.DB,
    "SELECT o.shipping_type, r.code, o.commune FROM orders o LEFT JOIN regions r ON r.id = o.region_id WHERE o.id = ?",
    orderId,
  );
  if (!o || o.shipping_type !== "desk") return info;
  info.desk = true;
  const wilaya = wilayaNumber(o.code);
  const creds = zrCreds(cfg);
  if (cfg.api !== "zr" || !creds || !wilaya) return info;
  try {
    const terr = await loadTerritories(env, creds, [wilaya]);
    const wilayaTerritory = terr.wilayaId.get(wilaya);
    if (!wilayaTerritory) return info;
    const hubs = (await driverFor(COURIER, "zr").hubs!(creds)).filter((h) => h.wilayaId === wilayaTerritory);
    info.hubs = hubs.map((h): HubView => ({ id: h.id, name: h.name, wilaya_code: wilaya }));
    const ours = await all<{ name: string; name_ar: string | null }>(env.DB, "SELECT name, name_ar FROM communes WHERE wilaya_code = ?", wilaya);
    const m = o.commune ? zrCommune(terr.communesOf(wilaya), ours, o.commune.trim()) : null;
    info.suggested = pickHub(hubs, wilayaTerritory, m && "commune" in m ? m.commune.id : null)?.id ?? null;
  } catch {
    /* the panel then offers no choice; sending reports the real error */
  }
  return info;
}

// ───────── syncing ─────────

type OpenRow = {
  id: string;
  order_id: string;
  tracking: string;
  courier_ref: string | null;
  state: string;
  raw_status: string | null;
  return_fee: number | null;
  order_status: string;
};
const OPEN_SELECT = `SELECT s.id, s.order_id, s.tracking, s.courier_ref, s.state, s.raw_status, s.return_fee, o.status AS order_status
  FROM shipments s JOIN orders o ON o.id = s.order_id`;

/** Credentials per platform: parcels with a ref live on the new platform, the others on Procolis. */
function accounts(cfg: CourierSettings) {
  return { zr: zrCreds(cfg), procolis: procolisCreds(cfg) };
}

/** Parcel states that move the order, and only from the order states listed here. */
const IN_TRANSIT: CourierStatus[] = ["picked_up", "in_transit", "at_hub", "out_for_delivery", "delivery_attempted", "on_hold", "return_in_transit"];
function orderMove(state: CourierStatus, orderStatus: string): "shipped" | "delivered" | "returned" | null {
  if (IN_TRANSIT.includes(state) && orderStatus === "confirmed") return "shipped";
  if (state === "delivered" && (orderStatus === "confirmed" || orderStatus === "shipped")) return "delivered";
  if (state === "returned" && (orderStatus === "confirmed" || orderStatus === "shipped" || orderStatus === "delivered")) return "returned";
  return null;
}

/**
 * Read the courier's state for parcels that are not finished, oldest-checked first, and bring the
 * orders along. Repeated runs are harmless: a state is recorded and moved on once.
 */
export async function syncShipments(env: AppEnv, opts: { limit?: number } = {}) {
  const cfg = await getCourierConfig(env);
  if (!cfg.enabled || (!zrCreds(cfg) && !procolisCreds(cfg))) throw new ShipError("ship_not_configured");
  const limit = Math.min(Math.max(opts.limit ?? SYNC_LIMIT, 1), SYNC_LIMIT);
  const rows = await all<OpenRow>(
    env.DB,
    `${OPEN_SELECT} WHERE s.courier = ? AND s.is_active = 1 AND s.tracking IS NOT NULL AND s.state NOT IN (${placeholders(TERMINAL_STATUSES.length)})
     ORDER BY s.synced_at ASC LIMIT ?`,
    COURIER,
    ...TERMINAL_STATUSES,
    limit,
  );
  return applySync(env, accounts(cfg), rows);
}

/** Refresh one parcel now (the order screen's Sync button), including its state history on the new platform. */
export async function syncOne(env: AppEnv, shipmentId: string): Promise<{ ok: boolean }> {
  const cfg = await getCourierConfig(env);
  if (!cfg.enabled) throw new ShipError("ship_not_configured");
  const row = await first<OpenRow>(env.DB, `${OPEN_SELECT} WHERE s.id = ? AND s.courier = ? AND s.is_active = 1 AND s.tracking IS NOT NULL`, shipmentId, COURIER);
  if (!row) throw new ShipError("ship_not_found");
  const acc = accounts(cfg);
  if (!(row.courier_ref ? acc.zr : acc.procolis)) throw new ShipError("ship_not_configured");
  const c = await applySync(env, acc, [row]);
  if (row.courier_ref && acc.zr) await recordHistory(env, acc.zr, row);
  return { ok: c.failed === 0 };
}

/** Add the courier's own state history to the parcel's events (each moment once). */
async function recordHistory(env: AppEnv, creds: Credentials, row: OpenRow) {
  try {
    const history = await driverFor(COURIER, "zr").history!(creds, row.courier_ref!);
    const known = new Set((await all<{ at: number; raw: string }>(env.DB, "SELECT at, raw FROM shipment_events WHERE shipment_id = ?", row.id)).map((e) => `${e.at}|${e.raw}`));
    const fresh = history.filter((h) => h.raw && !known.has(`${h.at}|${h.raw}`));
    for (let i = 0; i < fresh.length; i += STMT_CHUNK)
      await env.DB.batch(
        fresh
          .slice(i, i + STMT_CHUNK)
          .map((h) =>
            env.DB.prepare("INSERT INTO shipment_events (id, shipment_id, at, raw, state, place, source) VALUES (?, ?, ?, ?, ?, NULL, 'history')").bind(uid(), row.id, h.at, h.raw, h.status),
          ),
      );
  } catch {
    /* history is a bonus: the state itself is already synced */
  }
}

/** Cron: sync only when the account asks for it. */
export async function autoSyncShipments(env: AppEnv) {
  const c = await getCourierConfig(env);
  if (!c.enabled || !c.autoSync || (!zrCreds(c) && !procolisCreds(c))) return null;
  return syncShipments(env, { limit: SYNC_LIMIT });
}

async function applySync(env: AppEnv, creds: { zr: Credentials | null; procolis: Credentials | null }, all_rows: OpenRow[]) {
  const db = env.DB;
  const counts = { checked: 0, updated: 0, failed: 0 };
  const moves: Record<"shipped" | "delivered" | "returned", string[]> = { shipped: [], delivered: [], returned: [] };

  // New-platform parcels (they have a ref) and legacy ones go to their own API; a parcel whose
  // platform has no credentials any more is left alone.
  const groups: { rows: OpenRow[]; cred: Credentials; api: CourierApi }[] = [];
  const zrRows = all_rows.filter((r) => r.courier_ref);
  const legacy = all_rows.filter((r) => !r.courier_ref);
  if (zrRows.length && creds.zr) groups.push({ rows: zrRows, cred: creds.zr, api: "zr" });
  if (legacy.length && creds.procolis) groups.push({ rows: legacy, cred: creds.procolis, api: "procolis" });

  for (const g of groups) {
    const driver = driverFor(COURIER, g.api);
    counts.checked += g.rows.length;
    for (let i = 0; i < g.rows.length; i += TRACK_CHUNK) {
      const chunk = g.rows.slice(i, i + TRACK_CHUNK);
      const t = now();
      let found: Map<string, TrackResult> | null = null;
      let problem = "";
      try {
        found = await driver.trackMany(g.cred, chunk.map((r) => r.courier_ref ?? r.tracking));
      } catch (e) {
        problem = errorText(e);
      }

      const stmts: D1PreparedStatement[] = [];
      for (const row of chunk) {
        const r = found?.get(row.courier_ref ?? row.tracking);
        if (!r) {
          counts.failed++;
          stmts.push(db.prepare("UPDATE shipments SET error = ?, synced_at = ?, updated_at = ? WHERE id = ?").bind(problem || "not found at courier", t, t, row.id));
          continue;
        }
        counts.updated++;
        stmts.push(
          db.prepare("UPDATE shipments SET state = ?, raw_status = ?, error = NULL, synced_at = ?, updated_at = ? WHERE id = ?").bind(r.status, r.raw, t, t, row.id),
        );
        // The tracking number we stored was a stand-in (the parcel id): use the real one.
        if (r.tracking && r.tracking !== row.tracking) stmts.push(db.prepare("UPDATE shipments SET tracking = ? WHERE id = ?").bind(r.tracking, row.id));
        if (r.raw && r.raw !== (row.raw_status ?? "")) {
          stmts.push(
            db
              .prepare("INSERT INTO shipment_events (id, shipment_id, at, raw, state, place, source) VALUES (?, ?, ?, ?, ?, NULL, 'sync')")
              .bind(uid(), row.id, t, r.raw, r.status),
          );
          stmts.push(
            db
              .prepare("INSERT INTO order_events (id, order_id, type, note, admin_id, created_at) VALUES (?, ?, 'courier', ?, NULL, ?)")
              .bind(uid(), row.order_id, `ZR Express: ${r.raw}`, t),
          );
        }
        const move = orderMove(r.status, row.order_status);
        if (move) moves[move].push(row.order_id);
        if (move === "returned" && row.return_fee != null) {
          stmts.push(db.prepare("UPDATE orders SET return_fee = ?, updated_at = ? WHERE id = ?").bind(row.return_fee, t, row.order_id));
        }
      }
      for (let j = 0; j < stmts.length; j += STMT_CHUNK) await db.batch(stmts.slice(j, j + STMT_CHUNK));
    }
  }

  // Order moves go through the normal status path (stock, timestamps, timeline), as the system.
  if (moves.shipped.length) await setOrderStatus(env, moves.shipped, "shipped", SYSTEM_ACTOR);
  if (moves.delivered.length) await setOrderStatus(env, moves.delivered, "delivered", SYSTEM_ACTOR);
  if (moves.returned.length) await setOrderStatus(env, moves.returned, "returned", SYSTEM_ACTOR);
  return counts;
}

// ───────── cancelling a parcel ─────────

/**
 * Cancel the parcel of an order so the order can be edited and sent again. On the new platform the
 * parcel is deleted at ZR (refused once it moved past the early states: ZR's message is surfaced);
 * Procolis has no cancel, so the parcel is only deactivated here and `warning` tells the caller.
 */
export async function cancelShipment(env: AppEnv, shipmentId: string, actor: Actor): Promise<{ warning?: "ship_cancel_local_only" }> {
  if (!can(actor, "orders.fulfill") && !can(actor, "orders.confirm")) throw new ShipError("ship_forbidden");
  const row = await first<{ id: string; order_id: string; tracking: string | null; courier_ref: string | null; assigned_to: string | null }>(
    env.DB,
    `SELECT s.id, s.order_id, s.tracking, s.courier_ref, o.assigned_to FROM shipments s JOIN orders o ON o.id = s.order_id
     WHERE s.id = ? AND s.courier = ? AND s.is_active = 1`,
    shipmentId,
    COURIER,
  );
  if (!row) throw new ShipError("ship_not_found");
  if (!ownsOrder(actor, row.assigned_to)) throw new ShipError("ship_forbidden");

  let warning: "ship_cancel_local_only" | undefined;
  if (row.courier_ref) {
    const creds = zrCreds(await getCourierConfig(env));
    if (!creds) throw new ShipError("ship_not_configured");
    try {
      await driverFor(COURIER, "zr").cancel!(creds, row.courier_ref);
    } catch (e) {
      const msg = errorText(e);
      // Already gone at ZR: nothing left to delete, only our side to close.
      if (!/not found|404/i.test(msg)) throw new ShipError("ship_cancel_failed", msg);
    }
  } else warning = "ship_cancel_local_only";

  const t = now();
  await env.DB.batch([
    env.DB.prepare("UPDATE shipments SET is_active = 0, state = 'cancelled', raw_status = 'cancelled', error = NULL, updated_at = ? WHERE id = ?").bind(t, row.id),
    env.DB
      .prepare("INSERT INTO shipment_events (id, shipment_id, at, raw, state, place, source) VALUES (?, ?, ?, 'cancelled', 'cancelled', NULL, 'cancel')")
      .bind(uid(), row.id, t),
    env.DB
      .prepare("INSERT INTO order_events (id, order_id, type, note, admin_id, created_at) VALUES (?, ?, 'courier', ?, ?, ?)")
      .bind(uid(), row.order_id, `ZR Express: parcel ${row.tracking ?? ""} cancelled${warning ? " (here only, not at the courier)" : ""}`.replace("  ", " "), actor.id, t),
  ]);
  return warning ? { warning } : {};
}

// ───────── testing and fees ─────────

export async function testConnection(env: AppEnv): Promise<{ ok: true } | { ok: false; error: string; detail?: string }> {
  const { cfg, creds } = await savedCredentials(env);
  try {
    return (await driverFor(COURIER, cfg.api).test(creds)) ? { ok: true } : { ok: false, error: "ship_test_failed" };
  } catch (e) {
    return { ok: false, error: "ship_courier", detail: errorText(e) };
  }
}

const minor = (v: number | null) => (v == null ? null : Math.round(v * 100));

/**
 * Courier fees per wilaya into regions.courier_* (minor units). With `fillPrices`, a customer price
 * still at 0 takes the courier fee too. Customer prices are otherwise left alone.
 */
export async function importRates(env: AppEnv, opts: { fillPrices?: boolean } = {}): Promise<{ count: number }> {
  const { cfg, creds } = await savedCredentials(env);
  let rates: Rate[];
  try {
    rates = await driverFor(COURIER, cfg.api).rates(creds);
  } catch (e) {
    throw new ShipError("ship_courier", errorText(e));
  }
  const fill = opts.fillPrices ? 1 : 0;
  const stmts = rates
    .filter((r) => r.wilayaId >= 1 && r.wilayaId <= WILAYA_MAX)
    .map((r) => {
      const home = minor(r.home) ?? 0;
      const desk = minor(r.desk) ?? 0;
      return env.DB.prepare(
        `UPDATE regions SET courier_home_fee = ?, courier_desk_fee = ?, courier_return_fee = ?,
           home_price = CASE WHEN ? = 1 AND home_price = 0 AND ? > 0 THEN ? ELSE home_price END,
           desk_price = CASE WHEN ? = 1 AND desk_price = 0 AND ? > 0 THEN ? ELSE desk_price END
         WHERE CAST(code AS INTEGER) = ?`,
      ).bind(minor(r.home), minor(r.desk), minor(r.returnFee), fill, home, home, fill, desk, desk, r.wilayaId);
    });
  for (let i = 0; i < stmts.length; i += STMT_CHUNK) await env.DB.batch(stmts.slice(i, i + STMT_CHUNK));
  await bump(env, "catalog");
  return { count: stmts.length };
}

// ───────── screens ─────────

const ownClause = (actor: Subject & { id: string | null }, column: string) =>
  can(actor, "orders.view_all")
    ? { sql: "", args: [] as string[] }
    : { sql: ` AND (${column} IS NULL OR ${column} = ?)`, args: [actor.id ?? ""] };

export type ReadyRow = {
  id: string;
  number: number;
  customer_name: string;
  customer_phone: string;
  commune: string | null;
  region_name: string;
  wilaya_code: string | null;
  shipping_type: "home" | "desk";
  total: number;
};

/** Confirmed orders that have no parcel yet, oldest first. */
export async function readyToShip(env: AppEnv, actor: Subject & { id: string | null }): Promise<ReadyRow[]> {
  const own = ownClause(actor, "o.assigned_to");
  return all<ReadyRow>(
    env.DB,
    `SELECT o.id, o.number, o.customer_name, o.customer_phone, o.commune, o.region_name, r.code AS wilaya_code, o.shipping_type, o.total
     FROM orders o LEFT JOIN regions r ON r.id = o.region_id
     WHERE o.status = 'confirmed'
       AND NOT EXISTS (SELECT 1 FROM shipments s WHERE s.order_id = o.id AND s.is_active = 1 AND s.tracking IS NOT NULL)${own.sql}
     ORDER BY o.created_at ASC LIMIT 200`,
    ...own.args,
  );
}

export type ParcelRow = {
  id: string;
  order_id: string;
  tracking: string | null;
  state: CourierStatus;
  raw_status: string | null;
  cod_amount: number;
  fee: number | null;
  return_fee: number | null;
  stop_desk: number;
  error: string | null;
  synced_at: number | null;
  created_at: number;
  number: number;
  customer_name: string;
  customer_phone: string;
  commune: string | null;
  region_name: string;
  wilaya_code: string | null;
};

export async function listParcels(env: AppEnv, actor: Subject & { id: string | null }, filter: ParcelFilter): Promise<ParcelRow[]> {
  const own = ownClause(actor, "o.assigned_to");
  const where: string[] = [];
  const args: string[] = [];
  if (filter === "active") {
    where.push(`s.state NOT IN (${placeholders(TERMINAL_STATUSES.length)})`);
    args.push(...TERMINAL_STATUSES);
  } else if (filter === "delivered") where.push("s.state = 'delivered'");
  else if (filter === "returned") where.push("s.state IN ('return_in_transit', 'returned')");
  else if (filter === "issues") where.push("s.state IN ('delivery_attempted', 'on_hold', 'lost', 'unknown')");
  const cond = where.map((w) => ` AND ${w}`).join("");
  return all<ParcelRow>(
    env.DB,
    `SELECT s.id, s.order_id, s.tracking, s.state, s.raw_status, s.cod_amount, s.fee, s.return_fee, s.stop_desk, s.error, s.synced_at, s.created_at,
            o.number, o.customer_name, o.customer_phone, o.commune, o.region_name, r.code AS wilaya_code
     FROM shipments s JOIN orders o ON o.id = s.order_id LEFT JOIN regions r ON r.id = o.region_id
     WHERE s.is_active = 1 AND s.tracking IS NOT NULL${cond}${own.sql}
     ORDER BY s.created_at DESC LIMIT 200`,
    ...args,
    ...own.args,
  );
}

/** How many parcels each tab of the Shipments screen holds, plus orders ready to ship. */
export async function parcelCounts(env: AppEnv, actor: Subject & { id: string | null }): Promise<Record<"ready" | ParcelFilter, number>> {
  const own = ownClause(actor, "o.assigned_to");
  const terminal = placeholders(TERMINAL_STATUSES.length);
  const [ready, parcels] = await Promise.all([
    first<{ n: number }>(
      env.DB,
      `SELECT COUNT(*) AS n FROM orders o WHERE o.status = 'confirmed'
         AND NOT EXISTS (SELECT 1 FROM shipments s WHERE s.order_id = o.id AND s.is_active = 1 AND s.tracking IS NOT NULL)${own.sql}`,
      ...own.args,
    ),
    first<Record<ParcelFilter, number>>(
      env.DB,
      `SELECT COUNT(*) AS "all",
         COALESCE(SUM(s.state NOT IN (${terminal})), 0) AS active,
         COALESCE(SUM(s.state = 'delivered'), 0) AS delivered,
         COALESCE(SUM(s.state IN ('return_in_transit', 'returned')), 0) AS returned,
         COALESCE(SUM(s.state IN ('delivery_attempted', 'on_hold', 'lost', 'unknown')), 0) AS issues
       FROM shipments s JOIN orders o ON o.id = s.order_id
       WHERE s.is_active = 1 AND s.tracking IS NOT NULL${own.sql}`,
      ...TERMINAL_STATUSES,
      ...own.args,
    ),
  ]);
  return { ready: ready?.n ?? 0, all: 0, active: 0, delivered: 0, returned: 0, issues: 0, ...parcels };
}

/** The parcels of one order with their event history, for the order screen. */
export async function orderShipments(env: AppEnv, orderId: string): Promise<ShipmentView[]> {
  const rows = await all<{
    id: string;
    tracking: string | null;
    courier_ref: string | null;
    state: string;
    raw_status: string | null;
    cod_amount: number;
    stop_desk: number;
    error: string | null;
    is_active: number;
    synced_at: number | null;
    created_at: number;
  }>(
    env.DB,
    `SELECT id, tracking, courier_ref, state, raw_status, cod_amount, stop_desk, error, is_active, synced_at, created_at
     FROM shipments WHERE order_id = ? ORDER BY created_at DESC`,
    orderId,
  );
  if (!rows.length) return [];
  const events = await all<{ id: string; shipment_id: string; at: number; raw: string; state: string; place: string | null; source: string }>(
    env.DB,
    `SELECT id, shipment_id, at, raw, state, place, source FROM shipment_events
     WHERE shipment_id IN (${placeholders(rows.length)}) ORDER BY at DESC LIMIT 200`,
    ...rows.map((r) => r.id),
  );
  return rows.map((r) => ({
    id: r.id,
    tracking: r.tracking,
    courier_ref: r.courier_ref,
    state: r.state as CourierStatus,
    raw_status: r.raw_status,
    cod_amount: r.cod_amount,
    stop_desk: bool(r.stop_desk),
    error: r.error,
    is_active: bool(r.is_active),
    synced_at: r.synced_at,
    created_at: r.created_at,
    events: events
      .filter((e) => e.shipment_id === r.id)
      .slice(0, 20)
      .map((e): ShipmentEventView => ({ id: e.id, at: e.at, raw: e.raw, state: e.state as CourierStatus, place: e.place, source: e.source })),
  }));
}
