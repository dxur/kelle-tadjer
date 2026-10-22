/* Browser-only helpers: cart, attribution, pixels, view tracking. All are SSR-safe no-ops on the server. */
import { useEffect, useSyncExternalStore } from "react";
import { classifySource } from "./traffic";
import type { CartLine } from "./types";

const isBrowser = typeof window !== "undefined";

function safeGet(storage: "localStorage" | "sessionStorage", key: string) {
  try {
    return window[storage].getItem(key);
  } catch {
    return null;
  }
}
function safeSet(storage: "localStorage" | "sessionStorage", key: string, value: string) {
  try {
    window[storage].setItem(key, value);
  } catch {
    /* private mode / quota */
  }
}

// ───────── Cart ─────────
const CART_KEY = "kelle_cart_v2";
const cartListeners = new Set<() => void>();
let cartCache: CartLine[] | null = null;
const EMPTY_CART: CartLine[] = [];

function readCart(): CartLine[] {
  if (!isBrowser) return EMPTY_CART;
  if (cartCache) return cartCache;
  try {
    const parsed = JSON.parse(safeGet("localStorage", CART_KEY) ?? "[]");
    cartCache = Array.isArray(parsed) ? parsed : [];
  } catch {
    cartCache = [];
  }
  return cartCache!;
}

function writeCart(lines: CartLine[]) {
  cartCache = lines;
  safeSet("localStorage", CART_KEY, JSON.stringify(lines));
  cartListeners.forEach((l) => l());
}

if (isBrowser) {
  window.addEventListener("storage", (e) => {
    if (e.key === CART_KEY) {
      cartCache = null;
      cartListeners.forEach((l) => l());
    }
  });
}

const lineKey = (l: Pick<CartLine, "productId" | "variantId" | "selection">) =>
  `${l.productId}:${l.variantId ?? ""}:${l.selection.join("|")}`;

export const cart = {
  add(line: CartLine) {
    const lines = [...readCart()];
    const i = lines.findIndex((l) => lineKey(l) === lineKey(line));
    if (i >= 0) lines[i] = { ...lines[i], quantity: Math.min(99, lines[i].quantity + line.quantity) };
    else lines.push(line);
    writeCart(lines);
  },
  setQty(key: string, qty: number) {
    writeCart(readCart().map((l) => (lineKey(l) === key ? { ...l, quantity: Math.max(1, Math.min(99, qty)) } : l)));
  },
  remove(key: string) {
    writeCart(readCart().filter((l) => lineKey(l) !== key));
  },
  clear() {
    writeCart([]);
  },
  key: lineKey,
};

export function useCart() {
  const lines = useSyncExternalStore(
    (cb) => {
      cartListeners.add(cb);
      return () => cartListeners.delete(cb);
    },
    readCart,
    () => EMPTY_CART,
  );
  const count = lines.reduce((s, l) => s + l.quantity, 0);
  const subtotal = lines.reduce((s, l) => s + l.price * l.quantity, 0);
  return { lines, count, subtotal };
}

// ───────── Attribution (first touch per session) ─────────
const ATTR_KEY = "kelle_attr";
export type Attribution = { utm: Record<string, string>; referrer: string };

export function captureAttribution() {
  if (!isBrowser || safeGet("sessionStorage", ATTR_KEY)) return;
  const params = new URLSearchParams(window.location.search);
  const utm: Record<string, string> = {};
  for (const k of ["source", "medium", "campaign", "content"]) {
    const v = params.get(`utm_${k}`);
    if (v) utm[k] = v.slice(0, 150);
  }
  if (!utm.source) {
    if (params.get("fbclid")) utm.source = "facebook";
    else if (params.get("ttclid")) utm.source = "tiktok";
    else if (params.get("gclid")) utm.source = "google";
  }
  const referrer = document.referrer && !document.referrer.startsWith(window.location.origin) ? document.referrer : "";
  safeSet("sessionStorage", ATTR_KEY, JSON.stringify({ utm, referrer }));
}

export function getAttribution(): Attribution {
  try {
    const a = JSON.parse(safeGet("sessionStorage", ATTR_KEY) ?? "") as Partial<Attribution>;
    return { utm: a.utm ?? {}, referrer: a.referrer ?? "" };
  } catch {
    return { utm: {}, referrer: "" };
  }
}

// ───────── Pixels ─────────
declare global {
  interface Window {
    fbq?: ((...args: unknown[]) => void) & { loaded?: boolean };
    ttq?: { track: (...args: unknown[]) => void; page: () => void; load: (id: string) => void };
    __pixels?: Set<string>;
  }
}

const META_SNIPPET = (id: string) =>
  `!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init','${id}');fbq('track','PageView');`;

const TIKTOK_SNIPPET = (id: string) =>
  `!function(w,d,t){w.TiktokAnalyticsObject=t;var ttq=w[t]=w[t]||[];ttq.methods=["page","track","identify","instances","debug","on","off","once","ready","alias","group","enableCookie","disableCookie"],ttq.setAndDefer=function(t,e){t[e]=function(){t.push([e].concat(Array.prototype.slice.call(arguments,0)))}};for(var i=0;i<ttq.methods.length;i++)ttq.setAndDefer(ttq,ttq.methods[i]);ttq.instance=function(t){for(var e=ttq._i[t]||[],n=0;n<ttq.methods.length;n++)ttq.setAndDefer(e,ttq.methods[n]);return e},ttq.load=function(e,n){var i="https://analytics.tiktok.com/i18n/pixel/events.js";ttq._i=ttq._i||{},ttq._i[e]=[],ttq._i[e]._u=i,ttq._t=ttq._t||{},ttq._t[e]=+new Date,ttq._o=ttq._o||{},ttq._o[e]=n||{};var o=document.createElement("script");o.type="text/javascript",o.async=!0,o.src=i+"?sdkid="+e+"&lib="+t;var a=document.getElementsByTagName("script")[0];a.parentNode.insertBefore(o,a)};ttq.load('${id}');ttq.page();}(window,document,'ttq');`;

const PIXEL_ID = /^[A-Za-z0-9_-]{5,40}$/;

export function usePixels(ids: { metaPixelId?: string; tiktokPixelId?: string }) {
  const { metaPixelId, tiktokPixelId } = ids;
  useEffect(() => {
    captureAttribution();
    window.__pixels ??= new Set();
    const inject = (key: string, code: string) => {
      if (window.__pixels!.has(key)) return;
      window.__pixels!.add(key);
      const s = document.createElement("script");
      s.text = code;
      document.head.appendChild(s);
    };
    if (metaPixelId && PIXEL_ID.test(metaPixelId)) inject(`meta:${metaPixelId}`, META_SNIPPET(metaPixelId));
    if (tiktokPixelId && PIXEL_ID.test(tiktokPixelId)) inject(`tt:${tiktokPixelId}`, TIKTOK_SNIPPET(tiktokPixelId));
  }, [metaPixelId, tiktokPixelId]);
}

type PixelEvent = "ViewContent" | "AddToCart" | "InitiateCheckout" | "Purchase";
const TIKTOK_EVENT: Record<PixelEvent, string> = {
  ViewContent: "ViewContent",
  AddToCart: "AddToCart",
  InitiateCheckout: "InitiateCheckout",
  Purchase: "CompletePayment",
};

export function track(
  event: PixelEvent,
  data: { value?: number; currency?: string; contentIds?: string[]; contentName?: string; quantity?: number },
  eventId?: string,
) {
  if (!isBrowser) return;
  try {
    window.fbq?.(
      "track",
      event,
      {
        value: data.value,
        currency: data.currency,
        content_ids: data.contentIds,
        content_name: data.contentName,
        content_type: "product",
        num_items: data.quantity,
      },
      eventId ? { eventID: eventId } : undefined,
    );
  } catch {
    /* ignore */
  }
  try {
    window.ttq?.track(
      TIKTOK_EVENT[event],
      {
        value: data.value,
        currency: data.currency,
        content_type: "product",
        contents: data.contentIds?.map((id) => ({ content_id: id, quantity: data.quantity ?? 1 })),
      },
      eventId ? { event_id: eventId } : undefined,
    );
  } catch {
    /* ignore */
  }
}

// ───────── First-party analytics (no cookies, nothing personal) ─────────
export type TrackType = "view" | "add_to_cart" | "checkout";

function localDay() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * Report page views and funnel steps. "Unique" is decided in the visitor's own browser: a flag per
 * scope/step/day in localStorage. Views are always sent; funnel steps only the first time each day.
 */
export function trackEvents(events: Array<{ scope: string; type: TrackType }>) {
  if (!isBrowser || !events.length) return;
  captureAttribution();
  const day = localDay();
  const out: Array<{ scope: string; type: TrackType; first: boolean }> = [];
  for (const e of events) {
    const key = `kelle_seen:${e.type}:${e.scope}:${day}`;
    const first = !safeGet("localStorage", key);
    if (first) safeSet("localStorage", key, "1");
    if (e.type === "view" || first) out.push({ ...e, first });
  }
  pruneSeen(day);
  if (!out.length) return;
  const attribution = getAttribution();
  const body = JSON.stringify({ events: out, source: classifySource(attribution.utm?.source, attribution.referrer) });
  try {
    if (!navigator.sendBeacon?.("/api/track", new Blob([body], { type: "application/json" }))) {
      fetch("/api/track", { method: "POST", body, keepalive: true, headers: { "content-type": "application/json" } });
    }
  } catch {
    /* ignore */
  }
}

/** Drop "seen" flags from previous days (keeps localStorage tidy). */
function pruneSeen(day: string) {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k?.startsWith("kelle_seen:") && !k.endsWith(`:${day}`)) localStorage.removeItem(k);
    }
  } catch {
    /* ignore */
  }
}

/** Count a page view for the given scopes ("store", "page:<id>", "product:<id>"). */
export function useTrackView(scopes: string[]) {
  const key = scopes.join(",");
  useEffect(() => {
    if (key) trackEvents(key.split(",").map((scope) => ({ scope, type: "view" as const })));
  }, [key]);
}

/** The visit's traffic source (sent with orders so reports line up with visits). */
export function currentSource() {
  if (!isBrowser) return "direct";
  const a = getAttribution();
  return classifySource(a.utm?.source, a.referrer);
}

export function newEventId() {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : String(Date.now()) + Math.random();
}

/** Admin-provided extra <head> HTML (verification tags, extra scripts). Injected once on the client. */
export function useHeadHtml(html: string | undefined) {
  useEffect(() => {
    if (!html || document.head.dataset.customHead) return;
    document.head.dataset.customHead = "1";
    document.head.appendChild(document.createRange().createContextualFragment(html));
  }, [html]);
}
