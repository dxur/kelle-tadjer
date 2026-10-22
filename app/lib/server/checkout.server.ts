import type { AppLoadContext } from "react-router";
import type { Locale } from "../i18n";
import type { LandingPage, ShippingType } from "../types";
import { clientIp } from "./auth.server";
import { envOf, waitUntil } from "./db.server";
import { resolvePixels, sendOrderWebhook, sendServerPurchase, verifyTurnstile } from "./integrations.server";
import { createOrder, OrderError, type OrderItemInput } from "./orders.server";
import { isStoreLocked } from "./platform.server";
import { getSettings } from "./settings.server";

export type CheckoutResult =
  | { ok: true; orderId: string; number: number; total: number; currency: string; eventId: string }
  | { ok: false; error: string; field?: string };

/**
 * Shared order submission for the store checkout and landing-page forms.
 * Expects a form field "payload" containing JSON (see OrderForm component).
 */
export async function handleCheckout(
  request: Request,
  context: AppLoadContext,
  opts: { locale: Locale; page?: LandingPage | null },
): Promise<CheckoutResult> {
  const env = envOf(context);
  if (await isStoreLocked(env)) return { ok: false, error: "store_unavailable" };
  const settings = await getSettings(env);
  const form = await request.formData();

  let body: {
    customerName: string;
    customerPhone: string;
    regionId: string;
    shippingType: ShippingType;
    commune?: string;
    address?: string;
    note?: string;
    items: OrderItemInput[];
    offerIndex?: number | null;
    eventId?: string;
    utm?: Record<string, string>;
    referrer?: string;
    trafficSource?: string;
    pageUrl?: string;
  };
  try {
    body = JSON.parse(String(form.get("payload") ?? ""));
  } catch {
    return { ok: false, error: "invalid_request" };
  }

  const ip = clientIp(request);
  if (!(await verifyTurnstile(env, form.get("cf-turnstile-response") as string | null, ip))) {
    return { ok: false, error: "captcha_failed" };
  }

  try {
    const order = await createOrder(env, settings, {
      locale: opts.locale,
      customerName: body.customerName,
      customerPhone: body.customerPhone,
      regionId: body.regionId,
      shippingType: body.shippingType,
      commune: body.commune,
      address: body.address,
      note: body.note,
      items: Array.isArray(body.items) ? body.items : [],
      source: opts.page ? "page" : "store",
      page: opts.page,
      offerIndex: typeof body.offerIndex === "number" ? body.offerIndex : null,
      utm: body.utm,
      referrer: body.referrer,
      trafficSource: body.trafficSource,
      ip,
      country: (request as Request & { cf?: { country?: string } }).cf?.country,
      userAgent: request.headers.get("user-agent") ?? undefined,
    });

    const eventId = typeof body.eventId === "string" && body.eventId.length < 80 ? body.eventId : `order-${order.id}`;
    const pageUrl = typeof body.pageUrl === "string" ? body.pageUrl.slice(0, 500) : request.url;
    waitUntil(context, sendServerPurchase(settings, resolvePixels(settings, opts.page), order, request, eventId, pageUrl));
    waitUntil(
      context,
      sendOrderWebhook(env, settings, order, {
        commune: body.commune ?? null,
        address: body.address ?? null,
        shippingType: body.shippingType,
        note: body.note ?? null,
        source: opts.page ? "page" : "store",
        pageSlug: opts.page?.slug ?? null,
      }),
    );

    return { ok: true, orderId: order.id, number: order.number, total: order.total, currency: order.currency, eventId };
  } catch (e) {
    if (e instanceof OrderError) return { ok: false, error: e.code, field: e.field };
    console.error("checkout failed", e);
    return { ok: false, error: "server_error" };
  }
}
