/**
 * MCP tools for customers (phone-keyed, computed from orders) and marketing ad spend.
 * Money is DZD major units on the way in and out (3900 = 3,900 DZD); D1 keeps minor units.
 * Each tool wraps the existing server function; permissions match the admin screens.
 */
import { pick } from "../../i18n";
import { toMajor } from "../../money";
import { calendarDay, fail, int, iso, maj, moneyMinor, oneOf, RANGE_PROPS, rangeOf, required, str, bool, ToolError, type Tool } from "./args.server";
import { normalizePhone, dayKey } from "../../utils";
import { getCustomer, listCustomers, customerSummary, saveCustomer, type CustomerFilter, type CustomerSort } from "../customers.server";
import { addSpend, AdsError, deleteSpend, listSpend, PLATFORMS, spendSummary, type AdPlatform } from "../ads.server";

const CUSTOMER_FILTERS = ["all", "repeat", "returned", "blocked"] as const satisfies readonly CustomerFilter[];
const CUSTOMER_SORTS = ["last", "orders", "spent"] as const satisfies readonly CustomerSort[];

/** A DZD share, rounded to 4 decimals (0.2534 = 25.34%). */
const share = (s: number) => Math.round(s * 10_000) / 10_000;

/** Ad errors as messages the model can act on. */
const ADS_MESSAGES: Record<string, string> = {
  invalid_date: "day must be a real date, YYYY-MM-DD",
  invalid_platform: `platform must be one of: ${PLATFORMS.join(", ")}`,
  invalid_page: "no landing page with this page_id",
  invalid_product: "no product with this product_id",
  invalid_amount: "amount must be above 0 DZD",
  not_found: "no ad spend entry with this id",
  ads_imported: "this entry was imported from Meta and cannot be deleted by hand",
};

async function adsCall<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof AdsError) throw new ToolError(ADS_MESSAGES[e.code] ?? `ad spend error: ${e.code}`);
    throw e;
  }
}

const list_customers: Tool = {
  name: "list_customers",
  description:
    "Customers (one per phone number), 50 per page, with order counts, delivered/returned/cancelled counts, open orders, and total spent on delivered orders (DZD, major units). `q`: 3+ digits match the phone in any spelling; anything else matches a name used on their orders. Sort: last (last order), orders, or spent. Returns rows, total, pages, and page.",
  inputSchema: {
    type: "object",
    properties: {
      q: { type: "string", maxLength: 100, description: "Phone digits or a name." },
      filter: { type: "string", enum: [...CUSTOMER_FILTERS], description: "all (default), repeat (2+ orders), returned (at least one return), blocked." },
      sort: { type: "string", enum: [...CUSTOMER_SORTS], description: "last (default), orders, or spent." },
      page: { type: "integer", minimum: 1, description: "Page number, default 1." },
    },
  },
  need: "orders.view_all",
  annotations: { readOnlyHint: true },
  async run({ env }, a) {
    const q = str(a, "q", 100) ?? "";
    const filter = oneOf(a, "filter", CUSTOMER_FILTERS) ?? "all";
    const sort = oneOf(a, "sort", CUSTOMER_SORTS) ?? "last";
    const page = int(a, "page", 1, 100_000) ?? 1;
    const { rows, total, pages } = await listCustomers(env, { q, filter, sort, page });
    return {
      total,
      pages,
      page: Math.min(page, pages),
      rows: rows.map((r) => ({
        phone: r.phone,
        phone_normalized: r.phone_normalized,
        name: r.name,
        region: r.region,
        orders: r.orders,
        delivered: r.delivered,
        returned: r.returned,
        cancelled: r.cancelled,
        open: r.open,
        spent: maj(r.spent),
        first_at: iso(r.first_at),
        last_at: iso(r.last_at),
        is_blocked: r.is_blocked,
        note: r.note,
      })),
    };
  },
};

const get_customer: Tool = {
  name: "get_customer",
  description:
    "One customer by phone (any spelling: 0555…, 213555…, 555…). Returns the profile (counts, delivery rate, spent in DZD major units, note, blocked flag) and their orders, newest first (max 200). Errors if the phone has no orders.",
  inputSchema: {
    type: "object",
    properties: { phone: { type: "string", maxLength: 40, description: "Customer phone number." } },
    required: ["phone"],
  },
  need: "orders.view_all",
  annotations: { readOnlyHint: true },
  async run({ env }, a) {
    const phone = normalizePhone(required(a, "phone", 40));
    const c = phone ? await getCustomer(env, phone) : null;
    if (!c) fail("no customer with this phone number");
    const decided = c.delivered + c.returned;
    return {
      customer: {
        phone: c.phone,
        phone_normalized: c.phone_normalized,
        name: c.name,
        region: c.region,
        orders: c.orders,
        delivered: c.delivered,
        returned: c.returned,
        cancelled: c.cancelled,
        open: c.open,
        delivery_rate: decided > 0 ? share(c.delivered / decided) : null,
        spent: maj(c.spent),
        first_at: iso(c.first_at),
        last_at: iso(c.last_at),
        is_blocked: c.is_blocked,
        note: c.note,
      },
      orders: c.orders_list.map((o) => ({
        number: o.number,
        id: o.id,
        status: o.status,
        total: maj(o.total),
        created_at: iso(o.created_at),
        region: o.region_name,
        commune: o.commune,
      })),
    };
  },
};

const update_customer: Tool = {
  name: "update_customer",
  description:
    "Change what the team wrote about a customer: the note and/or the blocked flag. Partial: omitted fields keep their value. note: string (max 2000 chars), or empty string / null to clear it. Errors if the phone has no orders.",
  inputSchema: {
    type: "object",
    properties: {
      phone: { type: "string", maxLength: 40, description: "Customer phone number." },
      note: { type: ["string", "null"], maxLength: 2000, description: "Internal note. Empty string or null clears it." },
      is_blocked: { type: "boolean", description: "true blocks the customer, false unblocks." },
    },
    required: ["phone"],
  },
  need: "orders.view_all",
  async run({ env, admin }, a) {
    const phone = normalizePhone(required(a, "phone", 40));
    if (!phone) fail("phone is required");
    const hasNote = Object.prototype.hasOwnProperty.call(a, "note");
    const note = a.note;
    if (hasNote && note !== null && typeof note !== "string") fail("note must be a string or null");
    if (hasNote && typeof note === "string" && note.length > 2000) fail("note must be at most 2000 characters");
    const blocked = bool(a, "is_blocked");
    if (!hasNote && blocked === undefined) fail("give note and/or is_blocked to change");

    const current = await customerSummary(env, phone);
    if (current.orders === 0) fail("no customer with this phone number");

    const next = {
      note: hasNote ? ((note as string | null) ?? null) : current.note,
      is_blocked: blocked ?? current.is_blocked,
    };
    await saveCustomer(env, phone, next, admin.id);
    return { ok: true, phone_normalized: phone, note: next.note?.trim() || null, is_blocked: next.is_blocked };
  },
};

const list_ad_spend: Tool = {
  name: "list_ad_spend",
  description:
    "Ad spend entries in a period, newest first (max 500 rows), plus totals: overall, unattributed (no product), by product and by platform, with each share of the total. Money in DZD (major units). Default period: 30d. Platforms: " +
    PLATFORMS.join(", ") +
    ". Imported Meta rows have source 'meta'.",
  inputSchema: {
    type: "object",
    properties: {
      ...RANGE_PROPS,
      platform: { type: "string", enum: [...PLATFORMS], description: "Only this platform (the totals follow the period, not this filter)." },
    },
  },
  need: "marketing.manage",
  annotations: { readOnlyHint: true },
  async run({ env, settings }, a) {
    const range = rangeOf(a, settings.timezone, "30d");
    const platform = oneOf(a, "platform", PLATFORMS);
    const [rows, summary] = await Promise.all([
      listSpend(env, { from: range.from, to: range.to, platform }),
      spendSummary(env, range),
    ]);
    return {
      range,
      platform: platform ?? null,
      rows: rows.map((r) => ({
        id: r.id,
        day: r.day,
        platform: r.platform,
        product_id: r.product_id,
        product_name: r.product_name ? pick(r.product_name, settings.defaultLocale) : null,
        page_id: r.page_id,
        page_title: r.page_title,
        amount: toMajor(r.amount),
        source: r.source,
        note: r.note,
      })),
      totals: {
        total: toMajor(summary.total),
        unattributed: toMajor(summary.unattributed),
        byProduct: summary.byProduct.map((p) => ({
          product_id: p.productId,
          product_name: p.name ? pick(p.name, settings.defaultLocale) : null,
          amount: toMajor(p.amount),
          share: share(p.share),
        })),
        byPlatform: summary.byPlatform.map((p) => ({ platform: p.platform, amount: toMajor(p.amount), share: share(p.share) })),
      },
    };
  },
};

const add_ad_spend: Tool = {
  name: "add_ad_spend",
  description:
    "Record a manual ad spend entry. Amount in DZD (major units, e.g. 1500). Day defaults to today in the store timezone. Attach a product and/or a landing page (page_id); a page's product is used when product_id is left out. Without a product it counts as general brand spend. Platforms: " +
    PLATFORMS.join(", ") +
    ". Foreign-currency entries are not supported here.",
  inputSchema: {
    type: "object",
    properties: {
      amount: { type: "number", exclusiveMinimum: 0, description: "DZD, e.g. 1500." },
      platform: { type: "string", enum: [...PLATFORMS] },
      day: { type: "string", description: "YYYY-MM-DD. Default: today." },
      product_id: { type: "string", maxLength: 100, description: "Product the spend is for. Omit for general spend." },
      page_id: { type: "string", maxLength: 100, description: "Landing page the spend drove traffic to." },
      note: { type: "string", maxLength: 200 },
    },
    required: ["amount", "platform"],
  },
  need: "marketing.manage",
  async run({ env, admin, settings }, a) {
    const amount = moneyMinor(a, "amount", 1_000_000_000);
    if (!amount) fail("amount must be above 0 DZD");
    const platform = oneOf(a, "platform", PLATFORMS);
    if (!platform) fail(`platform is required, one of: ${PLATFORMS.join(", ")}`);
    const day = str(a, "day", 10) ?? dayKey(Date.now(), settings.timezone);
    if (!calendarDay(day)) fail("day must be a real date, YYYY-MM-DD");
    const productId = str(a, "product_id", 100) ?? null;
    const pageId = str(a, "page_id", 100) ?? null;
    const note = str(a, "note", 200) ?? null;

    const { id } = await adsCall(() =>
      addSpend(env, { day, platform: platform as AdPlatform, productId, pageId, note, amount }),
    );
    return { ok: true, id, day, platform, amount: toMajor(amount), product_id: productId, page_id: pageId, note };
  },
};

const delete_ad_spend: Tool = {
  name: "delete_ad_spend",
  description:
    "Delete a manual ad spend entry by its id (from list_ad_spend). Entries imported from Meta cannot be deleted. This cannot be undone.",
  inputSchema: {
    type: "object",
    properties: { id: { type: "string", maxLength: 100, description: "Ad spend entry id." } },
    required: ["id"],
  },
  need: "marketing.manage",
  annotations: { destructiveHint: true },
  async run({ env }, a) {
    const id = required(a, "id", 100);
    await adsCall(() => deleteSpend(env, id));
    return { ok: true, id };
  },
};

export const CRM_TOOLS: Tool[] = [list_customers, get_customer, update_customer, list_ad_spend, add_ad_spend, delete_ad_spend];
