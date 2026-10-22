import { toMajor } from "../money";
import type { StoreSettings } from "../settings";
import type { LandingPage } from "../types";
import { normalizePhone } from "../utils";
import { now, uid, type AppEnv } from "./db.server";
import type { CreatedOrder } from "./orders.server";

async function sha256Hex(s: string) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** E.164 digits without "+", as both Meta and TikTok expect before hashing. */
function e164(phone: string) {
  const d = normalizePhone(phone);
  return d.startsWith("0") ? `213${d.slice(1)}` : d;
}

function cookieValue(request: Request, name: string) {
  const m = (request.headers.get("cookie") ?? "").match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return m ? decodeURIComponent(m[1]) : undefined;
}

export type PixelIds = { metaPixelId: string; tiktokPixelId: string };

/** Pixel ids that apply to a request: a landing page may override the store's pixels. */
export function resolvePixels(settings: StoreSettings, page?: LandingPage | null): PixelIds {
  const t = page?.tracking;
  if (page && t && t.useStorePixels === false) {
    return { metaPixelId: t.metaPixelId ?? "", tiktokPixelId: t.tiktokPixelId ?? "" };
  }
  return {
    metaPixelId: t?.metaPixelId || settings.tracking.metaPixelId,
    tiktokPixelId: t?.tiktokPixelId || settings.tracking.tiktokPixelId,
  };
}

/**
 * Server-side Purchase events (Meta Conversions API + TikTok Events API).
 * Uses the same event_id as the browser pixel so the platforms deduplicate.
 */
export async function sendServerPurchase(
  settings: StoreSettings,
  pixels: PixelIds,
  order: CreatedOrder,
  request: Request,
  eventId: string,
  pageUrl: string,
) {
  const ip = request.headers.get("cf-connecting-ip") ?? undefined;
  const ua = request.headers.get("user-agent") ?? undefined;
  const phoneHash = await sha256Hex(e164(order.phone));
  const value = toMajor(order.total);
  const eventTime = Math.floor(order.createdAt / 1000);
  const tasks: Promise<unknown>[] = [];

  if (pixels.metaPixelId && settings.tracking.metaCapiToken) {
    const body = {
      data: [
        {
          event_name: "Purchase",
          event_time: eventTime,
          event_id: eventId,
          action_source: "website",
          event_source_url: pageUrl,
          user_data: {
            ph: [phoneHash],
            fn: [await sha256Hex(order.name.toLowerCase().split(/\s+/)[0] ?? "")],
            country: [await sha256Hex("dz")],
            client_ip_address: ip,
            client_user_agent: ua,
            fbp: cookieValue(request, "_fbp"),
            fbc: cookieValue(request, "_fbc"),
          },
          custom_data: {
            currency: order.currency,
            value,
            content_type: "product",
            content_ids: order.items.map((i) => i.productId),
            num_items: order.items.reduce((s, i) => s + i.quantity, 0),
            order_id: String(order.number),
          },
        },
      ],
      ...(settings.tracking.metaTestCode ? { test_event_code: settings.tracking.metaTestCode } : {}),
    };
    tasks.push(
      fetch(
        `https://graph.facebook.com/v21.0/${pixels.metaPixelId}/events?access_token=${encodeURIComponent(settings.tracking.metaCapiToken)}`,
        { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
      ).then(async (r) => {
        if (!r.ok) console.error("Meta CAPI error", r.status, await r.text());
      }),
    );
  }

  if (pixels.tiktokPixelId && settings.tracking.tiktokAccessToken) {
    const body = {
      event_source: "web",
      event_source_id: pixels.tiktokPixelId,
      data: [
        {
          event: "CompletePayment",
          event_time: eventTime,
          event_id: eventId,
          user: { phone: phoneHash, ip, user_agent: ua, ttp: cookieValue(request, "_ttp") },
          page: { url: pageUrl },
          properties: {
            currency: order.currency,
            value,
            content_type: "product",
            contents: order.items.map((i) => ({ content_id: i.productId, quantity: i.quantity, price: toMajor(i.unitPrice) })),
          },
        },
      ],
    };
    tasks.push(
      fetch("https://business-api.tiktok.com/open_api/v1.3/event/track/", {
        method: "POST",
        headers: { "content-type": "application/json", "Access-Token": settings.tracking.tiktokAccessToken },
        body: JSON.stringify(body),
      }).then(async (r) => {
        if (!r.ok) console.error("TikTok Events API error", r.status, await r.text());
      }),
    );
  }

  await Promise.allSettled(tasks);
}

/**
 * Google Sheets (Apps Script) webhook. The payload keeps the field names of the
 * previous store so an existing Apps Script keeps working unchanged.
 */
export async function sendOrderWebhook(env: AppEnv, settings: StoreSettings, order: CreatedOrder, extra: {
  commune: string | null;
  address: string | null;
  shippingType: string;
  note: string | null;
  source: string;
  pageSlug: string | null;
}) {
  const url = settings.integrations.sheetWebhookUrl;
  if (!url) return;
  const payload = {
    order: {
      id: order.id,
      order_number: order.number,
      created_at: new Date(order.createdAt).toISOString(),
      customer_name: order.name,
      customer_phone: order.phone,
      region_name: order.regionName,
      customer_city: extra.commune,
      customer_address: extra.address,
      shipping_type: extra.shippingType,
      status: "new",
      subtotal: toMajor(order.subtotal),
      shipping_price: toMajor(order.shippingPrice),
      total: toMajor(order.total),
      notes: extra.note,
      source: extra.source,
      page: extra.pageSlug,
    },
    items: order.items.map((i) => ({
      product_name: i.name,
      variant_label: i.variantLabel,
      sku: i.sku,
      quantity: i.quantity,
      unit_price: toMajor(i.unitPrice),
      line_total: toMajor(i.lineTotal),
    })),
  };
  let status: number | null = null;
  let error: string | null = null;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      redirect: "follow",
    });
    status = res.status;
    if (!res.ok) error = (await res.text()).slice(0, 500);
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  await env.DB.prepare("INSERT INTO webhook_log (id, order_id, target, status, error, created_at) VALUES (?, ?, 'sheet', ?, ?, ?)")
    .bind(uid(), order.id, status, error, now())
    .run();
}

/** Public site key for the order forms, or "" when Turnstile isn't fully configured. */
export function turnstileSiteKey(env: AppEnv) {
  return env.TURNSTILE_SITE_KEY && env.TURNSTILE_SECRET_KEY ? env.TURNSTILE_SITE_KEY : "";
}

export async function verifyTurnstile(env: AppEnv, token: string | null, ip: string) {
  if (!turnstileSiteKey(env)) return true;
  if (!token) return false;
  const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    body: new URLSearchParams({ secret: env.TURNSTILE_SECRET_KEY!, response: token, remoteip: ip }),
  });
  const data = (await res.json()) as { success: boolean };
  return data.success;
}
