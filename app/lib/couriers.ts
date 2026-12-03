/**
 * Courier integration, shared with the browser (no secrets here).
 *
 * One status vocabulary for every courier. Terminal states end sync: delivered, returned,
 * cancelled, lost. Only ZR Express is implemented; the courier list is the place to add others.
 */
export const COURIER_STATUSES = [
  "created",
  "pending_pickup",
  "picked_up",
  "in_transit",
  "at_hub",
  "out_for_delivery",
  "delivery_attempted",
  "delivered",
  "on_hold",
  "return_in_transit",
  "returned",
  "cancelled",
  "lost",
  "unknown",
] as const;
export type CourierStatus = (typeof COURIER_STATUSES)[number];

export const TERMINAL_STATUSES: readonly CourierStatus[] = ["delivered", "returned", "cancelled", "lost"];

export type CourierDef = { key: string; title: string; credentialFields: readonly string[] };

export const COURIERS: readonly CourierDef[] = [{ key: "zrexpress", title: "ZR Express", credentialFields: ["secretKey", "tenantId"] }];

/** ZR Express has two APIs: the new platform (api.zrexpress.app) and the legacy Procolis one. */
export const COURIER_APIS = ["zr", "procolis"] as const;
export type CourierApi = (typeof COURIER_APIS)[number];

/** A ZR pickup point (stop desk), as the order screen's hub picker sees it. */
export type HubView = { id: string; name: string; wilaya_code: number | null };

/** What the courier panel needs to send one order: the API in use and, for stop desk, the hubs to choose from. */
export type SendInfo = { api: CourierApi; desk: boolean; hubs: HubView[]; suggested: string | null };

export const courierDef = (key: string) => COURIERS.find((c) => c.key === key);

/** Orders per "send to courier" request (each one is a courier call plus a write). */
export const SEND_LIMIT = 15;

/** Filters on the parcels screen. */
export type ParcelFilter = "all" | "active" | "delivered" | "returned" | "issues";
export const PARCEL_FILTERS: ParcelFilter[] = ["all", "active", "delivered", "returned", "issues"];

export type ShipmentEventView = {
  id: string;
  at: number;
  raw: string;
  state: CourierStatus;
  place: string | null;
  source: string;
};

/** A parcel as the order screens see it (no courier fees: those are finance data). */
export type ShipmentView = {
  id: string;
  tracking: string | null;
  /** The courier's own parcel id (new ZR API): present when the parcel can be cancelled there. */
  courier_ref: string | null;
  state: CourierStatus;
  raw_status: string | null;
  cod_amount: number;
  stop_desk: boolean;
  error: string | null;
  is_active: boolean;
  synced_at: number | null;
  created_at: number;
  events: ShipmentEventView[];
};
