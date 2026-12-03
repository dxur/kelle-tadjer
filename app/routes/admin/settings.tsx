import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { CourierSettings } from "~/components/admin/courier-settings";
import { StatusSettings } from "~/components/admin/status-settings";
import { ImageField, LocalizedInput, PageHeader } from "~/components/admin/kit";
import { FEATURE_ICONS } from "~/components/store/bits";
import { Badge, Button, Card, CardHeader, Field, IconButton, Input, Select, Switch, Textarea } from "~/components/ui";
import { readJson, useAdmin, useJsonAction, type ActionResult } from "~/lib/admin";
import { isLocale, LOCALE_LABELS, LOCALES, type MessageKey } from "~/lib/i18n";
import { requireAdmin } from "~/lib/server/auth.server";
import { all, envOf, now, uid } from "~/lib/server/db.server";
import { courierView } from "~/lib/server/courier.server";
import { getOrderStatuses, saveOrderStatuses, StatusListError } from "~/lib/server/order-status.server";
import { getSettings, saveSettings } from "~/lib/server/settings.server";
import { FONTS, mergeSettings, type StoreSettings } from "~/lib/settings";
import { cn } from "~/lib/utils";
import type { Route } from "./+types/settings";

export async function loader({ request, context }: Route.LoaderArgs) {
  const env = envOf(context);
  await requireAdmin(env, request, "owner");
  const [settings, webhookLog, courier, statuses] = await Promise.all([
    getSettings(env, { fresh: true }),
    all<{ id: string; order_id: string | null; status: number | null; error: string | null; created_at: number }>(
      env.DB,
      "SELECT id, order_id, status, error, created_at FROM webhook_log ORDER BY created_at DESC LIMIT 10",
    ),
    courierView(env),
    getOrderStatuses(env),
  ]);
  return { settings, webhookLog, courier, statuses };
}

const HEX = /^#[0-9a-f]{6}$/i;

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const env = envOf(context);
  await requireAdmin(env, request, "owner");
  const body = await readJson<{ settings: StoreSettings; statuses?: unknown }>(request);

  if (body.intent === "save-statuses") {
    try {
      await saveOrderStatuses(env, body.statuses);
      return { ok: true };
    } catch (e) {
      if (e instanceof StatusListError) return { ok: false, error: e.code };
      throw e;
    }
  }

  if (body.intent === "test-webhook") {
    const s = await getSettings(env, { fresh: true });
    if (!s.integrations.sheetWebhookUrl) return { ok: false, error: "no_webhook" };
    const res = await fetch(s.integrations.sheetWebhookUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        order: { order_number: 0, created_at: new Date().toISOString(), customer_name: "TEST", customer_phone: "0555000000", region_name: "Test", status: "new", subtotal: 0, shipping_price: 0, total: 0 },
        items: [{ product_name: "Test", quantity: 1 }],
      }),
    }).catch((e: Error) => ({ ok: false, status: 0, statusText: e.message }) as Response);
    await env.DB.prepare("INSERT INTO webhook_log (id, target, status, error, created_at) VALUES (?, 'sheet-test', ?, ?, ?)")
      .bind(uid(), res.status, res.ok ? null : res.statusText, now())
      .run();
    return res.ok ? { ok: true, message: `HTTP ${res.status}` } : { ok: false, error: `HTTP ${res.status} ${res.statusText}` };
  }

  if (body.intent === "save") {
    const s = mergeSettings(body.settings);
    s.locales = s.locales.filter(isLocale);
    if (!s.locales.length) s.locales = ["ar"];
    if (!s.locales.includes(s.defaultLocale)) s.defaultLocale = s.locales[0];
    for (const [k, v] of Object.entries(s.theme)) {
      if (k !== "radius" && k !== "font" && !HEX.test(String(v))) return { ok: false, error: `invalid_color: ${k}` };
    }
    s.theme.radius = Math.max(0, Math.min(32, Number(s.theme.radius) || 0));
    if (!FONTS.includes(s.theme.font as (typeof FONTS)[number])) s.theme.font = "Cairo";
    try {
      new Intl.DateTimeFormat("en", { timeZone: s.timezone });
    } catch {
      return { ok: false, error: "invalid_timezone" };
    }
    await saveSettings(env, s);
    return { ok: true };
  }
  return { ok: false, error: "unknown_intent" };
}

const TABS = ["general", "appearance", "checkout", "statuses", "courier", "tracking", "integrations", "advanced"] as const;
type Tab = (typeof TABS)[number];

export default function Settings({ loaderData }: Route.ComponentProps) {
  const { t, date } = useAdmin();
  const [s, setS] = useState<StoreSettings>(loaderData.settings);
  const [params] = useSearchParams();
  const [tab, setTab] = useState<Tab>(() => (TABS as readonly string[]).includes(params.get("tab") ?? "") ? (params.get("tab") as Tab) : "general");
  const [dirty, setDirty] = useState(false);
  const save = useJsonAction({ onSuccess: () => setDirty(false) });
  const test = useJsonAction({ success: "" });
  const up = <K extends keyof StoreSettings>(key: K, v: StoreSettings[K]) => {
    setS((cur) => ({ ...cur, [key]: v }));
    setDirty(true);
  };

  return (
    <>
      <PageHeader
        title={t("admin.nav.settings")}
        actions={
          <>
          {
          // The courier and statuses tabs save on their own; this button saves the store settings document.
          tab === "courier" || tab === "statuses" ? null : (
            <Button disabled={!dirty} loading={save.busy} onClick={() => save.submit({ intent: "save", settings: s })}>
              {t("common.save")}
            </Button>
          )}
          </>
        }
      />
      <div className="mb-5 flex gap-1 overflow-x-auto rounded-lg bg-black/5 p-1">
        {TABS.map((k) => (
          <button key={k} onClick={() => setTab(k)} className={cn("shrink-0 flex-1 rounded-md px-3 py-1.5 text-sm font-semibold", tab === k ? "bg-surface shadow-sm" : "text-muted hover:text-fg")}>
            {t(`admin.settings.${k}` as MessageKey)}
          </button>
        ))}
      </div>

      {tab === "general" ? (
        <div className="grid gap-5">
          <Card>
            <CardHeader title={t("admin.settings.languages")} description={t("admin.settings.languagesHint")} />
            <div className="grid gap-4 p-5 sm:grid-cols-2">
              <div className="grid gap-2">
                {LOCALES.map((l) => (
                  <Switch
                    key={l}
                    checked={s.locales.includes(l)}
                    onChange={(on) => up("locales", on ? LOCALES.filter((x) => x === l || s.locales.includes(x)) : s.locales.filter((x) => x !== l))}
                    label={LOCALE_LABELS[l]}
                  />
                ))}
              </div>
              <Field label={t("admin.settings.defaultLocale")} hint={t("admin.settings.defaultLocaleHint")}>
                <Select value={s.defaultLocale} onChange={(e) => up("defaultLocale", e.target.value as StoreSettings["defaultLocale"])}>
                  {s.locales.map((l) => (
                    <option key={l} value={l}>
                      {LOCALE_LABELS[l]}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
          </Card>
          <Card className="grid gap-4 p-5 sm:grid-cols-2">
            <Field label={t("admin.settings.storeName")}>
              <LocalizedInput value={s.name} onChange={(v) => up("name", v)} />
            </Field>
            <Field label={t("admin.settings.tagline")}>
              <LocalizedInput value={s.tagline} onChange={(v) => up("tagline", v)} />
            </Field>
            <Field label={t("admin.settings.logo")}>
              <ImageField value={s.logoUrl} onChange={(v) => up("logoUrl", v)} aspect="aspect-[3/1] max-w-xs" />
            </Field>
            <Field label={t("admin.settings.favicon")}>
              <ImageField value={s.faviconUrl} onChange={(v) => up("faviconUrl", v)} aspect="aspect-square w-20" />
            </Field>
            <Field label={t("admin.settings.currency")}>
              <Input dir="ltr" value={s.currency} onChange={(e) => up("currency", e.target.value.toUpperCase().slice(0, 3))} />
            </Field>
            <Field label={t("admin.settings.timezone")}>
              <Input dir="ltr" value={s.timezone} onChange={(e) => up("timezone", e.target.value)} />
            </Field>
          </Card>
          <Card>
            <CardHeader title={t("admin.settings.contact")} />
            <div className="grid gap-4 p-5 sm:grid-cols-2">
              {(["phone", "whatsapp", "email", "instagram", "facebook", "tiktok"] as const).map((k) => (
                <Field key={k} label={t(`admin.contact.${k}`)}>
                  <Input dir="ltr" value={s.contact[k]} onChange={(e) => up("contact", { ...s.contact, [k]: e.target.value })} />
                </Field>
              ))}
              <Field label={t("admin.contact.hours")}>
                <LocalizedInput value={s.contact.hours} onChange={(hours) => up("contact", { ...s.contact, hours })} />
              </Field>
              <Field label={t("admin.settings.about")}>
                <LocalizedInput value={s.footer.about} onChange={(about) => up("footer", { about })} multiline rows={2} />
              </Field>
            </div>
          </Card>
        </div>
      ) : null}

      {tab === "appearance" ? (
        <div className="grid gap-5">
          <Card>
            <CardHeader title={t("admin.settings.theme")} />
            <div className="grid gap-4 p-5 sm:grid-cols-2 lg:grid-cols-4">
              {(["primary", "primaryText", "background", "surface", "text", "muted", "border"] as const).map((k) => (
                <Field key={k} label={t(`admin.theme.${k}`)}>
                  <div className="flex gap-2">
                    <input
                      type="color"
                      value={s.theme[k]}
                      onChange={(e) => up("theme", { ...s.theme, [k]: e.target.value })}
                      className="h-11 w-12 cursor-pointer rounded-lg border border-line bg-surface p-1"
                    />
                    <Input dir="ltr" value={s.theme[k]} onChange={(e) => up("theme", { ...s.theme, [k]: e.target.value })} />
                  </div>
                </Field>
              ))}
              <Field label={t("admin.theme.font")}>
                <Select value={s.theme.font} onChange={(e) => up("theme", { ...s.theme, font: e.target.value })}>
                  {FONTS.map((f) => (
                    <option key={f}>{f}</option>
                  ))}
                </Select>
              </Field>
              <Field label={t("admin.theme.radius")}>
                <Input type="number" min={0} max={32} value={s.theme.radius} onChange={(e) => up("theme", { ...s.theme, radius: Number(e.target.value) })} />
              </Field>
            </div>
          </Card>
          <Card>
            <CardHeader title={t("admin.settings.hero")} />
            <div className="grid gap-4 p-5 sm:grid-cols-2">
              <Field label={t("admin.editor.title")}>
                <LocalizedInput value={s.hero.title} onChange={(title) => up("hero", { ...s.hero, title })} />
              </Field>
              <Field label={t("admin.editor.buttonLabel")}>
                <LocalizedInput value={s.hero.cta} onChange={(cta) => up("hero", { ...s.hero, cta })} />
              </Field>
              <Field label={t("admin.editor.subtitle")} className="sm:col-span-2">
                <LocalizedInput value={s.hero.subtitle} onChange={(subtitle) => up("hero", { ...s.hero, subtitle })} multiline rows={2} />
              </Field>
              <Field label={t("admin.image")} hint={t("admin.settings.heroImageHint")}>
                <ImageField value={s.hero.imageUrl} onChange={(imageUrl) => up("hero", { ...s.hero, imageUrl })} />
              </Field>
            </div>
          </Card>
          <Card>
            <CardHeader
              title={t("admin.settings.features")}
              actions={
                <Button size="sm" variant="secondary" onClick={() => up("features", [...s.features, { icon: "sparkles", title: {}, text: {} }])}>
                  <Plus className="size-4" /> {t("common.add")}
                </Button>
              }
            />
            <div className="grid gap-3 p-5">
              {s.features.map((f, i) => (
                <div key={i} className="grid gap-3 rounded-lg border border-line p-3 sm:grid-cols-[120px_1fr_1fr_auto] sm:items-end">
                  <Select value={f.icon} onChange={(e) => up("features", s.features.map((x, k) => (k === i ? { ...x, icon: e.target.value } : x)))}>
                    {FEATURE_ICONS.map((ic) => (
                      <option key={ic}>{ic}</option>
                    ))}
                  </Select>
                  <LocalizedInput value={f.title} onChange={(title) => up("features", s.features.map((x, k) => (k === i ? { ...x, title } : x)))} />
                  <LocalizedInput value={f.text} onChange={(text) => up("features", s.features.map((x, k) => (k === i ? { ...x, text } : x)))} />
                  <IconButton label={t("common.remove")} className="hover:text-red-600" onClick={() => up("features", s.features.filter((_, k) => k !== i))}>
                    <Trash2 className="size-4" />
                  </IconButton>
                </div>
              ))}
            </div>
          </Card>
        </div>
      ) : null}

      {tab === "checkout" ? (
        <Card className="grid gap-5 p-5">
          <Switch checked={s.checkout.requireCommune} onChange={(v) => up("checkout", { ...s.checkout, requireCommune: v })} label={t("admin.settings.requireCommune")} />
          <Switch checked={s.checkout.requireAddressForHome} onChange={(v) => up("checkout", { ...s.checkout, requireAddressForHome: v })} label={t("admin.settings.requireAddress")} />
          <Switch checked={s.checkout.showNotes} onChange={(v) => up("checkout", { ...s.checkout, showNotes: v })} label={t("admin.settings.showNotes")} />
          <Field label={t("admin.settings.thankYou")} hint={t("admin.settings.thankYouHint")}>
            <LocalizedInput value={s.checkout.thankYou} onChange={(thankYou) => up("checkout", { ...s.checkout, thankYou })} multiline rows={2} />
          </Field>
        </Card>
      ) : null}

      {tab === "statuses" ? <StatusSettings statuses={loaderData.statuses} /> : null}
      {tab === "courier" ? <CourierSettings courier={loaderData.courier} /> : null}

      {tab === "tracking" ? (
        <div className="grid gap-5">
          <Card>
            <CardHeader title="Meta (Facebook / Instagram)" description={t("admin.settings.capiHint")} />
            <div className="grid gap-4 p-5 sm:grid-cols-2">
              <Field label="Pixel ID">
                <Input dir="ltr" value={s.tracking.metaPixelId} onChange={(e) => up("tracking", { ...s.tracking, metaPixelId: e.target.value.trim() })} />
              </Field>
              <Field label="Conversions API access token" hint={t("admin.settings.secretHint")}>
                <Input dir="ltr" type="password" value={s.tracking.metaCapiToken} onChange={(e) => up("tracking", { ...s.tracking, metaCapiToken: e.target.value.trim() })} />
              </Field>
              <Field label="Test event code" hint={t("admin.settings.testCodeHint")}>
                <Input dir="ltr" value={s.tracking.metaTestCode} onChange={(e) => up("tracking", { ...s.tracking, metaTestCode: e.target.value.trim() })} />
              </Field>
            </div>
          </Card>
          <Card>
            <CardHeader title="TikTok" description={t("admin.settings.capiHint")} />
            <div className="grid gap-4 p-5 sm:grid-cols-2">
              <Field label="Pixel ID">
                <Input dir="ltr" value={s.tracking.tiktokPixelId} onChange={(e) => up("tracking", { ...s.tracking, tiktokPixelId: e.target.value.trim() })} />
              </Field>
              <Field label="Events API access token" hint={t("admin.settings.secretHint")}>
                <Input dir="ltr" type="password" value={s.tracking.tiktokAccessToken} onChange={(e) => up("tracking", { ...s.tracking, tiktokAccessToken: e.target.value.trim() })} />
              </Field>
            </div>
          </Card>
        </div>
      ) : null}

      {tab === "integrations" ? (
        <Card>
          <CardHeader title="Google Sheets" description={t("admin.settings.sheetsHint")} />
          <div className="grid gap-4 p-5">
            <Field label="Apps Script Web App URL">
              <div className="flex gap-2">
                <Input
                  dir="ltr"
                  value={s.integrations.sheetWebhookUrl}
                  placeholder="https://script.google.com/macros/s/…/exec"
                  onChange={(e) => up("integrations", { ...s.integrations, sheetWebhookUrl: e.target.value.trim() })}
                />
                <Button variant="secondary" loading={test.busy} disabled={dirty || !s.integrations.sheetWebhookUrl} onClick={() => test.submit({ intent: "test-webhook" })}>
                  {t("admin.settings.test")}
                </Button>
              </div>
            </Field>
            <details className="rounded-lg bg-bg p-3 text-sm">
              <summary className="cursor-pointer font-semibold">{t("admin.settings.sheetsHowTo")}</summary>
              <pre dir="ltr" className="mt-3 overflow-x-auto rounded bg-zinc-900 p-3 text-xs leading-5 text-zinc-100">{APPS_SCRIPT}</pre>
            </details>
            {loaderData.webhookLog.length ? (
              <div>
                <p className="mb-2 text-sm font-medium">{t("admin.settings.recentDeliveries")}</p>
                <ul className="grid gap-1 text-xs">
                  {loaderData.webhookLog.map((w) => (
                    <li key={w.id} className="flex items-center gap-2">
                      <Badge tone={w.status && w.status < 400 ? "green" : "red"}>{w.status ?? "ERR"}</Badge>
                      <span className="text-muted">{date(w.created_at)}</span>
                      {w.error ? <span className="truncate text-red-600">{w.error}</span> : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        </Card>
      ) : null}

      {tab === "advanced" ? (
        <Card className="grid gap-4 p-5">
          <Field label={t("admin.settings.customCss")}>
            <Textarea dir="ltr" rows={8} className="font-mono text-xs" value={s.advanced.customCss} onChange={(e) => up("advanced", { ...s.advanced, customCss: e.target.value })} />
          </Field>
          <Field label={t("admin.settings.headHtml")} hint={t("admin.settings.headHtmlHint")}>
            <Textarea dir="ltr" rows={5} className="font-mono text-xs" value={s.advanced.headHtml} onChange={(e) => up("advanced", { ...s.advanced, headHtml: e.target.value })} />
          </Field>
        </Card>
      ) : null}
    </>
  );
}

const APPS_SCRIPT = `function doPost(e) {
  var data = JSON.parse(e.postData.contents);
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getActiveSheet();
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(["Order","Date","Name","Phone","Wilaya","Commune","Address","Delivery","Items","SKU","Subtotal","Shipping","Total","Notes","Source"]);
  }
  var o = data.order;
  sheet.appendRow([
    o.order_number, o.created_at, o.customer_name, o.customer_phone, o.region_name,
    o.customer_city || "", o.customer_address || "", o.shipping_type,
    data.items.map(function (i) { return i.quantity + "x " + i.product_name + (i.variant_label ? " (" + i.variant_label + ")" : ""); }).join("\\n"),
    data.items.map(function (i) { return i.sku || ""; }).join("\\n"),
    o.subtotal, o.shipping_price, o.total, o.notes || "", o.page || o.source || ""
  ]);
  return ContentService.createTextOutput(JSON.stringify({ ok: true })).setMimeType(ContentService.MimeType.JSON);
}
// Deploy → New deployment → Web app → Who has access: Anyone → copy the /exec URL.`;
