/**
 * Courier API drivers. One interface per courier; ZR Express is implemented on its new platform
 * (api.zrexpress.app, default) and on the legacy Procolis API.
 * Ported from the kelle logistics module, itself from ShippingDz / dzship (MIT).
 */
import { courierDef, type CourierDef, type CourierStatus } from "../../couriers";
import { canonicalStatus, zrStatus } from "./statuses";

export type Credentials = Record<string, string>;

export type ParcelRequest = {
  /** Our order number, as the courier's reference. */
  reference: string;
  customerName: string;
  phone: string;
  wilayaId: number;
  wilayaName: string;
  commune: string;
  address: string;
  products: string;
  quantity: number;
  /** Amount to collect, in major units (DZD). */
  amount: number;
  stopDesk: boolean;
  note?: string | null;
  /** New platform only. */
  externalId?: string;
  cityTerritoryId?: string;
  districtTerritoryId?: string;
  hubId?: string | null;
  items?: { name: string; unitPrice: number; quantity: number }[];
};

export type ParcelResult = { tracking: string; /** The courier's own parcel id, when it has one. */ ref?: string | null; raw: unknown };
export type TrackResult = {
  raw: string;
  status: CourierStatus;
  /** Set when the courier reports a tracking number different from the one we asked with. */
  tracking?: string;
  events: { at: string | null; raw: string; status: CourierStatus; place?: string | null }[];
};
/** Fees in major units (DZD); null when the courier does not quote them. */
export type Rate = { wilayaId: number; home: number | null; desk: number | null; returnFee: number | null };

export class CourierError extends Error {}

export interface CourierDriver {
  def: CourierDef;
  test(c: Credentials): Promise<boolean>;
  rates(c: Credentials): Promise<Rate[]>;
  create(c: Credentials, p: ParcelRequest): Promise<ParcelResult>;
  track(c: Credentials, tracking: string): Promise<TrackResult>;
  /** Current state of many parcels at once, keyed by the ref/tracking asked with. Unknown parcels are left out. */
  trackMany(c: Credentials, keys: string[]): Promise<Map<string, TrackResult>>;
  /** Delete a parcel at the courier (only while it is still in an early state). */
  cancel?(c: Credentials, ref: string): Promise<void>;
  /** Wilayas and communes with the courier's own ids. */
  territories?(c: Credentials): Promise<CourierTerritory[]>;
  /** Pickup points (stop desks). */
  hubs?(c: Credentials): Promise<CourierHub[]>;
  /** Full state history of one parcel, oldest first. */
  history?(c: Credentials, ref: string): Promise<{ at: number; raw: string; status: CourierStatus }[]>;
}

export type CourierTerritory = { id: string; kind: "wilaya" | "commune"; code: number | null; name: string; nameAr: string | null; parentId: string | null };
export type CourierHub = { id: string; name: string; wilayaId: string | null; communeId: string | null };

const TIMEOUT = 20_000;

/** fetch with a timeout. Network failures become CourierError (host only: never the URL's query or headers). */
export async function call(url: string, init: RequestInit & { json?: unknown } = {}) {
  const { json, ...rest } = init;
  try {
    return await fetch(url, {
      ...rest,
      body: json === undefined ? rest.body : JSON.stringify(json),
      headers: { ...(json === undefined ? {} : { "content-type": "application/json" }), accept: "application/json", ...(rest.headers ?? {}) },
      signal: AbortSignal.timeout(TIMEOUT),
    });
  } catch (e) {
    throw new CourierError(`${new URL(url).host} unreachable (${e instanceof Error ? e.message : String(e)})`);
  }
}

export async function jsonOf(res: Response) {
  const text = await res.text();
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return text;
  }
}

/** Local 0XXXXXXXXX form couriers expect. */
export function nationalPhone(raw: string) {
  let d = raw.replace(/\D/g, "");
  if (d.startsWith("00213")) d = "0" + d.slice(5);
  else if (d.startsWith("213")) d = "0" + d.slice(3);
  return d;
}

// ───────── Procolis (ZR Express, legacy) ─────────
const PROCOLIS = "https://procolis.com/api_v1";
/** Tracking requests accepted per /lire call. */
const LIRE_BATCH = 50;

export function zrExpressDriver(def: CourierDef): CourierDriver {
  const h = (c: Credentials) => ({ token: c.token, key: c.key });

  async function trackMany(c: Credentials, trackings: string[]) {
    const out = new Map<string, TrackResult>();
    for (let i = 0; i < trackings.length; i += LIRE_BATCH) {
      const chunk = trackings.slice(i, i + LIRE_BATCH);
      const res = await call(`${PROCOLIS}/lire`, { method: "POST", headers: h(c), json: { Colis: chunk.map((Tracking) => ({ Tracking })) } });
      if (!res.ok) throw new CourierError(`${def.title}: tracking refused (HTTP ${res.status})`);
      const d = await jsonOf(res);
      const rows: unknown[] = Array.isArray(d?.Colis) ? d.Colis : [];
      for (const row of rows as Record<string, unknown>[]) {
        const tracking = String(row?.Tracking ?? "").trim();
        if (!tracking) continue;
        const raw = String(row.Situation ?? row.status ?? "");
        // Procolis gives the current situation only, no history: the caller records changes.
        out.set(tracking, { raw, status: canonicalStatus(raw), events: [] });
      }
    }
    return out;
  }

  return {
    def,
    async test(c) {
      const res = await call(`${PROCOLIS}/token`, { headers: h(c) });
      const d = await jsonOf(res);
      return res.status === 200 && String(d?.Statut ?? "").startsWith("Accès activé");
    },
    async rates(c) {
      const res = await call(`${PROCOLIS}/tarification`, { method: "POST", headers: h(c), json: {} });
      const d = await jsonOf(res);
      if (!res.ok || !Array.isArray(d)) throw new CourierError(`${def.title}: could not read fees`);
      return (d as { IDWilaya: number; Domicile?: number; Stopdesk?: number; Annuler?: number }[]).map((w) => ({
        wilayaId: Number(w.IDWilaya),
        home: w.Domicile != null ? Number(w.Domicile) : null,
        desk: w.Stopdesk != null ? Number(w.Stopdesk) : null,
        returnFee: w.Annuler != null ? Number(w.Annuler) : null,
      }));
    },
    async create(c, p) {
      const colis = {
        Tracking: p.reference,
        TypeLivraison: p.stopDesk ? "1" : "0",
        TypeColis: "0",
        Confrimee: "1",
        Client: p.customerName,
        MobileA: nationalPhone(p.phone),
        MobileB: "",
        Adresse: p.address || p.commune,
        IDWilaya: String(p.wilayaId),
        Commune: p.commune,
        Total: String(Math.round(p.amount)),
        Note: p.note ?? "",
        TProduit: p.products.slice(0, 255),
        id_Externe: p.reference,
        Source: "",
      };
      const res = await call(`${PROCOLIS}/add_colis`, { method: "POST", headers: h(c), json: { Colis: [colis] } });
      const d = await jsonOf(res);
      const r = d?.Colis?.[0];
      if (!r) throw new CourierError(`${def.title}: no answer`);
      if (r.MessageRetour === "Double Tracking") throw new CourierError(`${def.title}: this order was already sent (duplicate reference)`);
      if (r.MessageRetour !== "Good") throw new CourierError(`${def.title} refused the parcel: ${r.MessageRetour}`);
      return { tracking: String(r.Tracking ?? p.reference), raw: r };
    },
    async track(c, tracking) {
      const row = (await trackMany(c, [tracking])).get(tracking);
      if (!row) throw new CourierError(`${def.title}: parcel ${tracking} not found`);
      return row;
    },
    trackMany,
  } satisfies CourierDriver;
}

// ───────── ZR Express, new platform ─────────
const ZR = "https://api.zrexpress.app/api/v1";
/** Parcels per search call: each id/tracking is one OR filter. */
const ZR_BATCH = 50;
const ZR_PAGE = 1000;

/** The ReadyToDispatch workflow state id per tenant, found once from the workflows endpoint. */
const readyState = new Map<string, string>();

/** Phone in +213 international format. */
export function intlPhone(raw: string) {
  const n = nationalPhone(raw);
  return n.startsWith("0") ? `+213${n.slice(1)}` : raw.trim().startsWith("+") ? raw.trim() : `+213${n}`;
}

/** The message ZR gives for a refused request: validation `errors[].description`, else `detail`/`title`. */
function zrMessage(d: unknown, status: number): string {
  const o = d as { errors?: unknown; detail?: unknown; title?: unknown; message?: unknown } | string | null;
  if (typeof o === "string") return o.slice(0, 300) || `HTTP ${status}`;
  const errs = Array.isArray(o?.errors) ? (o.errors as { description?: unknown; message?: unknown }[]) : [];
  const list = errs.map((e) => String(e?.description ?? e?.message ?? "")).filter(Boolean);
  if (list.length) return list.join("; ").slice(0, 300);
  if (o?.errors && typeof o.errors === "object" && !Array.isArray(o.errors)) {
    const flat = Object.values(o.errors as Record<string, unknown>).flat().map(String).filter(Boolean);
    if (flat.length) return flat.join("; ").slice(0, 300);
  }
  return String(o?.detail ?? o?.title ?? o?.message ?? `HTTP ${status}`).slice(0, 300);
}

/** Sends the key and tenant as headers only; they are never part of an error message. */
async function zrCall(title: string, c: Credentials, method: string, path: string, json?: unknown): Promise<unknown> {
  const res = await call(`${ZR}${path}`, { method, json, headers: { "X-Api-Key": c.secretKey ?? "", "X-Tenant": c.tenantId ?? "" } });
  const d = await jsonOf(res);
  if (res.status === 401 || res.status === 403) throw new CourierError(`${title}: credentials refused (HTTP ${res.status})`);
  if (!res.ok) throw new CourierError(`${title}: ${zrMessage(d, res.status)}`);
  return d;
}

type ZrParcel = {
  id?: string;
  trackingNumber?: string;
  state?: { name?: string; description?: string };
  situation?: { name?: string; slug?: string };
  isReturn?: boolean;
  returnedAt?: string | null;
};

const isUuid = (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
/** ZR timestamps may come without an offset: they are UTC. */
const zrTime = (v: unknown) => {
  const s = String(v ?? "");
  const t = Date.parse(/(Z|[+-]\d\d:\d\d)$/.test(s) ? s : `${s}Z`);
  return Number.isFinite(t) ? t : Date.now();
};

function zrTrack(p: ZrParcel): TrackResult {
  const state = p.state?.name ?? "";
  const raw = [p.state?.description || state, p.situation?.name].filter(Boolean).join(" · ");
  return { raw, status: zrStatus(state, p.situation?.slug, p.isReturn && !p.returnedAt), tracking: p.trackingNumber, events: [] };
}

export function zrPlatformDriver(def: CourierDef): CourierDriver {
  const post = (c: Credentials, path: string, json: unknown) => zrCall(def.title, c, "POST", path, json);

  async function pages<T>(c: Credentials, path: string, filter?: unknown): Promise<T[]> {
    const out: T[] = [];
    for (let n = 1; n <= 10; n++) {
      const d = (await post(c, path, { pageNumber: n, pageSize: ZR_PAGE, ...(filter ? { advancedFilter: filter } : {}) })) as { items?: T[]; hasNext?: boolean };
      out.push(...(d?.items ?? []));
      if (!d?.hasNext) break;
    }
    return out;
  }

  async function readyStateId(c: Credentials) {
    const cached = readyState.get(c.tenantId);
    if (cached) return cached;
    const d = (await post(c, "/workflows/search", { pageNumber: 1, pageSize: 50 })) as { items?: { isDefault?: boolean; states?: { id: string; name: string }[] }[] };
    const wf = d?.items?.find((w) => w.isDefault) ?? d?.items?.[0];
    const st = wf?.states?.find((x) => x.name === "pret_a_expedier");
    if (!st) throw new CourierError(`${def.title}: no "ready to dispatch" state in the workflow`);
    readyState.set(c.tenantId, st.id);
    return st.id;
  }

  async function trackMany(c: Credentials, keys: string[]) {
    const out = new Map<string, TrackResult>();
    for (let i = 0; i < keys.length; i += ZR_BATCH) {
      const chunk = keys.slice(i, i + ZR_BATCH);
      const filters = chunk.map((k) => ({ field: isUuid(k) ? "id" : "trackingNumber", operator: "eq", value: k }));
      const d = (await post(c, "/parcels/search", {
        pageNumber: 1,
        pageSize: ZR_BATCH,
        advancedFilter: filters.length === 1 ? filters[0] : { logic: "or", filters },
      })) as { items?: ZrParcel[] };
      for (const p of d?.items ?? []) {
        const r = zrTrack(p);
        if (p.id) out.set(p.id, r);
        if (p.trackingNumber) out.set(p.trackingNumber, r);
      }
    }
    return out;
  }

  return {
    def,
    async test(c) {
      await post(c, "/workflows/search", { pageNumber: 1, pageSize: 1 });
      return true;
    },
    async rates(c) {
      const d = (await zrCall(def.title, c, "GET", "/delivery-pricing/rates")) as {
        rates?: { toTerritoryCode?: number; toTerritoryLevel?: string; deliveryPrices?: { deliveryType: string; price: number; discountedPrice?: number | null }[] }[];
      };
      const out: Rate[] = [];
      for (const r of d?.rates ?? []) {
        if (r.toTerritoryLevel !== "wilaya" || !r.toTerritoryCode) continue;
        const price = (type: string) => {
          const p = r.deliveryPrices?.find((x) => x.deliveryType === type);
          return p ? Number(p.discountedPrice ?? p.price) : null;
        };
        out.push({ wilayaId: Number(r.toTerritoryCode), home: price("home"), desk: price("pickup-point"), returnFee: price("return") });
      }
      if (!out.length) throw new CourierError(`${def.title}: could not read fees`);
      return out;
    },
    async territories(c) {
      type T = { id: string; code?: number; name: string; nameArabic?: string; level: string; parentId?: string | null };
      const [wilayas, communes] = await Promise.all([
        pages<T>(c, "/territories/search", { field: "level", operator: "eq", value: "wilaya" }),
        pages<T>(c, "/territories/search", { field: "level", operator: "eq", value: "commune" }),
      ]);
      const map = (t: T, kind: "wilaya" | "commune"): CourierTerritory => ({
        id: t.id,
        kind,
        code: kind === "wilaya" && t.code ? Number(t.code) : null,
        name: t.name,
        nameAr: t.nameArabic ?? null,
        parentId: t.parentId ?? null,
      });
      return [...wilayas.map((t) => map(t, "wilaya")), ...communes.map((t) => map(t, "commune"))];
    },
    async hubs(c) {
      type H = { id: string; name: string; isPickupPoint?: boolean; isVisible?: boolean; address?: { cityTerritoryId?: string; districtTerritoryId?: string } };
      const list = await pages<H>(c, "/hubs/search");
      return list
        .filter((h) => h.isPickupPoint && h.isVisible !== false)
        .map((h) => ({ id: h.id, name: h.name, wilayaId: h.address?.cityTerritoryId ?? null, communeId: h.address?.districtTerritoryId ?? null }));
    },
    async create(c, p) {
      const zrText = (v: string) => v.replace(/\s*\|\s*/g, " / ");
      if (!p.cityTerritoryId || !p.districtTerritoryId) throw new CourierError(`${def.title}: unknown destination`);
      if (p.stopDesk && !p.hubId) throw new CourierError(`${def.title}: a pickup point is needed`);
      const pad = (v: string, min: number) => (v.length >= min ? v : `${v}${" -".repeat(min)}`.slice(0, min));
      const body: Record<string, unknown> = {
        customer: { customerId: crypto.randomUUID(), name: pad(p.customerName.trim().slice(0, 100), 2), phone: { number1: intlPhone(p.phone) } },
        deliveryAddress: { cityTerritoryId: p.cityTerritoryId, districtTerritoryId: p.districtTerritoryId, street: (p.address || p.commune).slice(0, 250) },
        orderedProducts: (p.items?.length ? p.items : [{ name: p.products, unitPrice: p.amount, quantity: p.quantity || 1 }]).map((i) => ({
          stockType: "none",
          // ZR refuses "|" in product names (variant labels are joined with " | ").
          productName: zrText(i.name).slice(0, 200),
          unitPrice: i.unitPrice,
          quantity: i.quantity,
        })),
        amount: p.amount,
        description: pad(zrText(p.products).slice(0, 250), 2),
        externalId: p.externalId ?? p.reference,
        deliveryType: p.stopDesk ? "pickup-point" : "home",
      };
      if (p.stopDesk) body.hubId = p.hubId;
      if (c.readyToDispatch !== "0") body.stateId = await readyStateId(c);
      const created = (await post(c, "/parcels", body)) as { id?: string };
      const ref = created?.id;
      if (!ref) throw new CourierError(`${def.title}: no answer`);
      // POST returns only the id: the tracking number is on the parcel itself.
      let tracking = "";
      for (let n = 0; n < 2 && !tracking; n++) {
        try {
          tracking = ((await zrCall(def.title, c, "GET", `/parcels/${ref}`)) as ZrParcel)?.trackingNumber ?? "";
        } catch {
          /* retried once, then falls back to the id */
        }
      }
      return { tracking: tracking || ref, ref, raw: created };
    },
    async track(c, key) {
      const row = (await trackMany(c, [key])).get(key);
      if (!row) throw new CourierError(`${def.title}: parcel ${key} not found`);
      return row;
    },
    trackMany,
    async cancel(c, ref) {
      await zrCall(def.title, c, "DELETE", `/parcels/${encodeURIComponent(ref)}`);
    },
    async history(c, ref) {
      const d = (await zrCall(def.title, c, "GET", `/parcels/${encodeURIComponent(ref)}/state-history`)) as {
        createdAt?: string;
        newState?: { name?: string; description?: string };
        situations?: { name?: string; slug?: string }[];
      }[];
      return (Array.isArray(d) ? d : [])
        .map((h) => {
          const sit = h.situations?.[h.situations.length - 1];
          return {
            at: zrTime(h.createdAt),
            raw: [h.newState?.description || h.newState?.name, sit?.name].filter(Boolean).join(" · "),
            status: zrStatus(h.newState?.name, sit?.slug),
          };
        })
        .sort((a, b) => a.at - b.at);
    },
  } satisfies CourierDriver;
}

export function driverFor(key: string, api: "zr" | "procolis" = "zr"): CourierDriver {
  const def = courierDef(key);
  if (!def || key !== "zrexpress") throw new CourierError(`Unknown courier ${key}`);
  return api === "procolis" ? zrExpressDriver(def) : zrPlatformDriver(def);
}
