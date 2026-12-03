import { Megaphone, Trash2 } from "lucide-react";
import { useState } from "react";
import { Form } from "react-router";
import { MoneyInput, PageHeader, StatCard, TabStrip, td, th } from "~/components/admin/kit";
import { Badge, Button, Card, CardHeader, EmptyState, Field, IconButton, Input, Select, Switch, toast } from "~/components/ui";
import { readJson, useAdmin, useJsonAction } from "~/lib/admin";
import { parseLocalized, type Localized, type MessageKey } from "~/lib/i18n";
import { currencyLabel, formatNumber, formatPercent, toMajor, toMinor } from "~/lib/money";
import { requireAdmin } from "~/lib/server/auth.server";
import { addSpend, AdsError, defaultRange, deleteSpend, listSpend, spendSummary } from "~/lib/server/ads.server";
import { all, envOf } from "~/lib/server/db.server";
import { listCampaigns, metaView, MetaError, saveMetaConfig, setCampaignMapping, syncMetaSpend, testMeta, type MetaAccount } from "~/lib/server/meta-ads.server";
import { getSettings } from "~/lib/server/settings.server";
import { dayKey, isDay } from "~/lib/utils";
import type { Route } from "./+types/marketing";

const TABS = ["spend", "campaigns", "meta"] as const;
type Tab = (typeof TABS)[number];
const PLATFORMS = ["meta", "tiktok", "google", "snapchat", "influencer", "other"] as const;
const PLATFORM_KEYS: Record<string, MessageKey> = {
  meta: "ads.platform.meta",
  tiktok: "ads.platform.tiktok",
  google: "ads.platform.google",
  snapchat: "ads.platform.snapchat",
  influencer: "ads.platform.influencer",
  other: "ads.platform.other",
};

export async function loader({ request, context }: Route.LoaderArgs) {
  const env = envOf(context);
  await requireAdmin(env, request, "marketing.manage");
  const url = new URL(request.url);
  const settings = await getSettings(env);
  const today = dayKey(Date.now(), settings.timezone);
  const asked = url.searchParams.get("tab");
  const tab: Tab = (TABS as readonly string[]).includes(asked ?? "") ? (asked as Tab) : "spend";

  const fallback = defaultRange(today);
  let from = url.searchParams.get("from") ?? "";
  let to = url.searchParams.get("to") ?? "";
  if (!isDay(from)) from = fallback.from;
  if (!isDay(to)) to = fallback.to;
  if (from > to) [from, to] = [to, from];

  const [products, pages, meta, entries, summary, campaigns] = await Promise.all([
    all<{ id: string; name: string; sku: string | null }>(env.DB, "SELECT id, name, sku FROM products ORDER BY sort_order, created_at"),
    all<{ id: string; title: string; product_id: string | null }>(env.DB, "SELECT id, title, product_id FROM pages ORDER BY updated_at DESC"),
    metaView(env),
    tab === "spend" ? listSpend(env, { from, to }) : Promise.resolve([]),
    tab === "spend" ? spendSummary(env, { from, to }) : Promise.resolve(null),
    tab === "campaigns" ? listCampaigns(env, { from, to }) : Promise.resolve([]),
  ]);

  return {
    tab,
    from,
    to,
    today,
    currency: settings.currency,
    products: products.map((p) => ({ id: p.id, name: parseLocalized(p.name) as Localized, sku: p.sku })),
    pages,
    meta,
    entries,
    summary,
    campaigns,
  };
}

/** Result of every action on this screen; the extra fields feed the Meta tab. */
type MarketingResult =
  | { ok: true; accounts?: MetaAccount[]; accountsSynced?: number; rows?: number; campaigns?: number }
  | { ok: false; error: string; detail?: string };

export async function action({ request, context }: Route.ActionArgs): Promise<MarketingResult> {
  const env = envOf(context);
  await requireAdmin(env, request, "marketing.manage");
  const b = await readJson<Record<string, unknown>>(request);
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  try {
    switch (b.intent) {
      case "add":
        await addSpend(env, {
          day: b.day,
          platform: b.platform,
          productId: str(b.productId) || null,
          pageId: str(b.pageId) || null,
          note: b.note,
          amount: b.amount,
          amountForeign: b.amountForeign,
          currency: b.currency,
          fxRate: b.fxRate,
        });
        return { ok: true };
      case "delete":
        await deleteSpend(env, str(b.id));
        return { ok: true };
      case "map":
        await setCampaignMapping(env, str(b.platform) || "meta", str(b.campaignId), str(b.productId) || null, str(b.pageId) || null);
        return { ok: true };
      case "config":
        await saveMetaConfig(env, {
          token: b.token,
          accountIds: b.accountIds,
          fxRate: b.fxRate,
          enabled: b.enabled,
          autoSync: b.autoSync,
        });
        return { ok: true };
      case "test": {
        const r = await testMeta(env);
        return { ok: true, accounts: r.accounts };
      }
      case "import": {
        const r = await syncMetaSpend(env, { days: 30 });
        return { ok: true, accountsSynced: r.accounts, rows: r.rows, campaigns: r.campaigns };
      }
      default:
        return { ok: false, error: "unknown_intent" };
    }
  } catch (e) {
    // a message on screen, never a 500
    if (e instanceof AdsError) return { ok: false, error: e.code };
    if (e instanceof MetaError) return { ok: false, error: e.code, detail: e.detail };
    throw e;
  }
}

type Data = Route.ComponentProps["loaderData"];

export default function Marketing({ loaderData }: Route.ComponentProps) {
  const { tab, from, to, today, products, pages, meta, entries, summary, campaigns } = loaderData;
  const { t, currency } = useAdmin();
  const range = `&from=${from}&to=${to}`;

  return (
    <>
      <PageHeader title={t("admin.nav.marketing")} description={t("ads.description")} />
      <TabStrip
        tabs={[
          { key: "spend", to: `?tab=spend${range}`, label: t("ads.tab.spend"), active: tab === "spend" },
          { key: "campaigns", to: `?tab=campaigns${range}`, label: t("ads.tab.campaigns"), active: tab === "campaigns" },
          { key: "meta", to: "?tab=meta", label: t("ads.tab.meta"), active: tab === "meta" },
        ]}
      />
      {tab === "campaigns" ? (
        <CampaignsTab from={from} to={to} products={products} pages={pages} campaigns={campaigns} />
      ) : tab === "meta" ? (
        <MetaTab meta={meta} />
      ) : summary ? (
        <SpendTab from={from} to={to} today={today} currency={currency} products={products} pages={pages} meta={meta} entries={entries} summary={summary} />
      ) : null}
    </>
  );
}

// ───────── Spend ─────────

function SpendTab({
  from,
  to,
  today,
  currency,
  products,
  pages,
  meta,
  entries,
  summary,
}: Pick<Data, "from" | "to" | "today" | "products" | "pages" | "meta" | "entries"> & { currency: string; summary: NonNullable<Data["summary"]> }) {
  const { t, money, tr, locale } = useAdmin();
  const [f, setF] = useState({
    day: today,
    platform: "meta",
    productId: "",
    pageId: "",
    mode: "store" as "store" | "usd",
    amount: null as number | null,
    usd: "",
    rate: meta.fxRate ? String(meta.fxRate) : "",
    note: "",
  });
  const act = useJsonAction({ onSuccess: () => setF((x) => ({ ...x, amount: null, usd: "", note: "" })) });

  const usdMinor = toMinor(f.usd);
  const rate = Number(f.rate.replace(",", "."));
  const converted = f.mode === "usd" && usdMinor > 0 && rate > 0 ? Math.round(usdMinor * rate) : 0;

  const metaAmount = summary.byPlatform.find((p) => p.platform === "meta")?.amount ?? 0;
  const platformLabel = (p: string) => t(PLATFORM_KEYS[p] ?? "ads.platform.other");
  const productName = (p: { name: Localized | null } | undefined) => (p?.name ? tr(p.name) : "") || "—";

  return (
    <>
      <Card className="mb-5 min-w-0">
        <Form method="get" className="flex flex-wrap items-end gap-3 p-5">
          <input type="hidden" name="tab" value="spend" />
          <Field label={t("ads.range.from")}>
            <Input type="date" name="from" defaultValue={from} />
          </Field>
          <Field label={t("ads.range.to")}>
            <Input type="date" name="to" defaultValue={to} />
          </Field>
          <Button type="submit" variant="secondary">
            {t("ads.range.apply")}
          </Button>
        </Form>
      </Card>

      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label={t("ads.stat.total")} value={money(summary.total)} />
        <StatCard label={t("ads.stat.meta")} value={money(metaAmount)} sub={formatPercent(summary.total ? metaAmount / summary.total : 0)} />
        <StatCard label={t("ads.stat.other")} value={money(summary.total - metaAmount)} />
        <StatCard
          label={t("ads.stat.unattributed")}
          value={money(summary.unattributed)}
          sub={formatPercent(summary.total ? summary.unattributed / summary.total : 0)}
          hint={t("ads.stat.unattributedHint")}
        />
      </div>

      <Card className="mb-5 min-w-0">
        <CardHeader title={t("ads.byProduct")} />
        {summary.byProduct.length === 0 ? (
          <p className="px-5 py-6 text-sm text-muted">{t("ads.noSpend")}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b border-line bg-bg/60">
                <tr>
                  <th className={th}>{t("ads.col.product")}</th>
                  <th className={th}>{t("admin.spend")}</th>
                  <th className={th}>{t("ads.col.share")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {summary.byProduct.map((r) => (
                  <tr key={r.productId ?? "general"}>
                    <td className={td}>{r.productId ? (r.name ? tr(r.name) : "—") : <span className="text-muted">{t("ads.general")}</span>}</td>
                    <td className={`${td} font-semibold tabular`}>{money(r.amount)}</td>
                    <td className={`${td} tabular text-muted`}>{formatPercent(r.share)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card className="mb-5 min-w-0">
        <CardHeader title={t("ads.add")} />
        <form
          className="grid gap-3 p-5 sm:grid-cols-2 lg:grid-cols-3"
          onSubmit={(e) => {
            e.preventDefault();
            act.submit({
              intent: "add",
              day: f.day,
              platform: f.platform,
              productId: f.productId,
              pageId: f.pageId,
              note: f.note,
              ...(f.mode === "usd" ? { currency: "USD", amountForeign: usdMinor, fxRate: rate } : { amount: f.amount ?? 0 }),
            });
          }}
        >
          <Field label={t("admin.date")}>
            <Input type="date" value={f.day} onChange={(e) => setF({ ...f, day: e.target.value })} />
          </Field>
          <Field label={t("admin.marketing.platform")}>
            <Select value={f.platform} onChange={(e) => setF({ ...f, platform: e.target.value })}>
              {PLATFORMS.map((p) => (
                <option key={p} value={p}>
                  {platformLabel(p)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t("ads.field.product")}>
            <Select value={f.productId} onChange={(e) => setF({ ...f, productId: e.target.value })}>
              <option value="">{t("ads.general")}</option>
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {tr(p.name) || p.sku || p.id}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t("ads.field.landing")}>
            <Select
              value={f.pageId}
              onChange={(e) => {
                const page = pages.find((p) => p.id === e.target.value);
                // a landing page belongs to its product: show it straight away
                setF({ ...f, pageId: e.target.value, productId: page?.product_id ?? f.productId });
              }}
            >
              <option value="">{t("ads.noPage")}</option>
              {pages.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t("ads.currency")}>
            <Select value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value as "store" | "usd" })}>
              <option value="store">{t("ads.currency.store")}</option>
              <option value="usd">{t("ads.currency.usd")}</option>
            </Select>
          </Field>
          {f.mode === "store" ? (
            <Field label={t("admin.spend")}>
              <MoneyInput value={f.amount} nullable onChange={(amount) => setF({ ...f, amount })} />
            </Field>
          ) : (
            <Field label={t("ads.usdAmount")} hint={converted ? t("ads.converted", { amount: money(converted) }) : undefined}>
              <Input inputMode="decimal" dir="ltr" value={f.usd} onChange={(e) => setF({ ...f, usd: e.target.value.replace(/[^\d.,]/g, "") })} className="tabular" />
            </Field>
          )}
          {f.mode === "usd" ? (
            <Field label={t("ads.rate", { store: currencyLabel(currency, locale) })} hint={t("ads.rateHint")}>
              <Input inputMode="decimal" dir="ltr" value={f.rate} onChange={(e) => setF({ ...f, rate: e.target.value.replace(/[^\d.,]/g, "") })} className="tabular" />
            </Field>
          ) : null}
          <Field label={t("admin.note")}>
            <Input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
          </Field>
          <div className="flex items-end sm:col-span-2 lg:col-span-3">
            <Button type="submit" loading={act.busy}>
              {t("common.add")}
            </Button>
          </div>
        </form>
      </Card>

      <Card className="min-w-0">
        <CardHeader title={t("ads.entries")} />
        {entries.length === 0 ? (
          <EmptyState icon={<Megaphone />} title={t("ads.empty")} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b border-line bg-bg/60">
                <tr>
                  <th className={th}>{t("admin.date")}</th>
                  <th className={th}>{t("admin.marketing.platform")}</th>
                  <th className={th}>{t("ads.col.product")}</th>
                  <th className={th}>{t("ads.field.landing")}</th>
                  <th className={th}>{t("admin.spend")}</th>
                  <th className={th}>{t("ads.col.billed")}</th>
                  <th className={th}>{t("admin.note")}</th>
                  <th className={th}>{t("ads.source.manual")}</th>
                  <th className="w-12" />
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {entries.map((e) => (
                  <tr key={e.id}>
                    <td className={`${td} tabular`}>{e.day}</td>
                    <td className={td}>{platformLabel(e.platform)}</td>
                    <td className={td}>{e.product_name ? tr(e.product_name) : <span className="text-muted">{t("ads.general")}</span>}</td>
                    <td className={td}>{e.page_title ?? <span className="text-muted">—</span>}</td>
                    <td className={`${td} font-semibold whitespace-nowrap tabular`}>{money(e.amount)}</td>
                    <td className={`${td} whitespace-nowrap text-muted tabular`}>
                      {e.currency && e.amount_foreign != null ? `${formatNumber(toMajor(e.amount_foreign), 2)} ${e.currency} × ${formatNumber(e.fx_rate ?? 0, 4)}` : ""}
                    </td>
                    <td className={`${td} text-muted`}>{e.note}</td>
                    <td className={td}>
                      {e.source === "meta" ? <Badge tone="cyan">{t("ads.source.meta")}</Badge> : <Badge>{t("ads.source.manual")}</Badge>}
                    </td>
                    <td className="px-2">
                      {e.source === "manual" ? (
                        <IconButton label={t("common.delete")} className="hover:text-red-600" onClick={() => act.submit({ intent: "delete", id: e.id })}>
                          <Trash2 className="size-4" />
                        </IconButton>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}

// ───────── Campaigns ─────────

function CampaignsTab({
  from,
  to,
  products,
  pages,
  campaigns,
}: Pick<Data, "from" | "to" | "products" | "pages" | "campaigns">) {
  const { t, money, tr } = useAdmin();
  const map = useJsonAction({ success: t("admin.saved") });
  const unmapped = campaigns.filter((c) => !c.productId && !c.pageId).length;

  return (
    <Card className="min-w-0">
      <CardHeader title={t("ads.tab.campaigns")} description={`${t("ads.campaigns.description")} ${from} → ${to}`} />
      {unmapped > 0 ? (
        <p className="border-b border-line bg-amber-50 px-5 py-2.5 text-sm font-medium text-amber-900">{t("ads.campaigns.unmappedCount", { count: unmapped })}</p>
      ) : null}
      {campaigns.length === 0 ? (
        <EmptyState icon={<Megaphone />} title={t("ads.campaigns.emptyRange")} description={t("ads.campaigns.empty")} />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="border-b border-line bg-bg/60">
              <tr>
                <th className={th}>{t("ads.col.campaign")}</th>
                <th className={th}>{t("admin.spend")}</th>
                <th className={th}>{t("ads.field.product")}</th>
                <th className={th}>{t("ads.field.landing")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {campaigns.map((c) => {
                const free = !c.productId && !c.pageId;
                return (
                  <tr key={c.campaignId} className={free ? "bg-amber-50/60" : undefined}>
                    <td className={td}>
                      <p className="font-semibold">{c.name}</p>
                      <p className="mt-0.5 text-xs text-muted tabular">
                        {c.accountId ? `act_${c.accountId}` : ""} {c.lastDay ? `· ${t("ads.col.lastDay")} ${c.lastDay}` : ""}
                      </p>
                      {free ? (
                        <Badge tone="amber" className="mt-1">
                          {t("ads.campaigns.unmapped")}
                        </Badge>
                      ) : null}
                    </td>
                    <td className={td}>
                      <p className="font-semibold whitespace-nowrap tabular">{money(c.amount)}</p>
                      {c.currency && c.amountForeign != null ? (
                        <p className="text-xs text-muted whitespace-nowrap tabular">
                          {formatNumber(toMajor(c.amountForeign), 2)} {c.currency}
                        </p>
                      ) : null}
                    </td>
                    <td className={td}>
                      <Select
                        aria-label={t("ads.field.product")}
                        className="min-w-44"
                        value={c.productId ?? ""}
                        disabled={map.busy}
                        onChange={(e) => map.submit({ intent: "map", platform: "meta", campaignId: c.campaignId, productId: e.target.value, pageId: c.pageId ?? "" })}
                      >
                        <option value="">{t("ads.general")}</option>
                        {products.map((p) => (
                          <option key={p.id} value={p.id}>
                            {tr(p.name) || p.sku || p.id}
                          </option>
                        ))}
                      </Select>
                    </td>
                    <td className={td}>
                      <Select
                        aria-label={t("ads.field.landing")}
                        className="min-w-44"
                        value={c.pageId ?? ""}
                        disabled={map.busy}
                        onChange={(e) => map.submit({ intent: "map", platform: "meta", campaignId: c.campaignId, productId: c.productId ?? "", pageId: e.target.value })}
                      >
                        <option value="">{t("ads.noPage")}</option>
                        {pages.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.title}
                          </option>
                        ))}
                      </Select>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

// ───────── Meta account ─────────

type MarketingOk = Extract<MarketingResult, { ok: true }>;
type MarketingFail = Extract<MarketingResult, { ok: false }>;

function MetaTab({ meta }: Pick<Data, "meta">) {
  const { t } = useAdmin();
  const [secret, setSecret] = useState("");
  const [cfg, setCfg] = useState({
    accountIds: meta.accountIds.join(", "),
    fxRate: meta.fxRate ? String(meta.fxRate) : "",
    enabled: meta.enabled,
    autoSync: meta.autoSync,
  });
  const save = useJsonAction({ onSuccess: () => setSecret("") });
  const test = useJsonAction({ success: t("ads.meta.testOk") });
  const imp = useJsonAction({
    success: "",
    onSuccess: (d) => {
      const r = d as unknown as MarketingOk;
      toast.success(t("ads.meta.imported", { rows: r.rows ?? 0, campaigns: r.campaigns ?? 0, accounts: r.accountsSynced ?? 0 }));
    },
  });

  // the last results, read back from the fetchers
  const lastTest = test.data as unknown as MarketingResult | undefined;
  const accounts = lastTest?.ok ? lastTest.accounts : undefined;
  const failure = lastTest && !lastTest.ok ? (lastTest as MarketingFail).detail : undefined;
  const lastImport = imp.data as unknown as MarketingResult | undefined;
  const importFailure = lastImport && !lastImport.ok ? (lastImport as MarketingFail).detail : undefined;

  return (
    <Card className="min-w-0">
      <CardHeader title={t("ads.tab.meta")} description={t("ads.meta.description")} />
      <div className="grid gap-4 p-5">
        {!meta.configured ? <p className="text-sm font-medium text-amber-700">{t("ads.meta.notSetUp")}</p> : null}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t("ads.meta.token")} hint={meta.tokenHint ? t("ads.meta.tokenSaved", { hint: meta.tokenHint }) : undefined}>
            <Input type="password" autoComplete="off" dir="ltr" value={secret} onChange={(e) => setSecret(e.target.value)} />
          </Field>
          <Field label={t("ads.meta.accounts")} hint={t("ads.meta.accountsHint")}>
            <Input dir="ltr" value={cfg.accountIds} placeholder="act_123456789" onChange={(e) => setCfg({ ...cfg, accountIds: e.target.value })} />
          </Field>
          <Field label={t("ads.meta.fxRate")} hint={t("ads.meta.fxHint")}>
            <Input inputMode="decimal" dir="ltr" value={cfg.fxRate} placeholder="250" className="tabular" onChange={(e) => setCfg({ ...cfg, fxRate: e.target.value.replace(/[^\d.,]/g, "") })} />
          </Field>
        </div>
        <Switch checked={cfg.enabled} onChange={(enabled) => setCfg({ ...cfg, enabled })} label={t("ads.meta.enabled")} description={t("ads.meta.enabledHint")} />
        <Switch checked={cfg.autoSync} onChange={(autoSync) => setCfg({ ...cfg, autoSync })} label={t("ads.meta.autoSync")} description={t("ads.meta.autoSyncHint")} />
        <p className="text-sm text-muted">{t("ads.meta.helper")}</p>
        <div className="flex flex-wrap gap-2">
          <Button
            loading={save.busy}
            onClick={() => save.submit({ intent: "config", token: secret, accountIds: cfg.accountIds, fxRate: cfg.fxRate, enabled: cfg.enabled, autoSync: cfg.autoSync })}
          >
            {t("ads.meta.save")}
          </Button>
          <Button variant="secondary" loading={test.busy} disabled={!meta.configured} onClick={() => test.submit({ intent: "test" })}>
            {t("ads.meta.test")}
          </Button>
          <Button variant="secondary" loading={imp.busy} disabled={!meta.configured || !cfg.enabled} onClick={() => imp.submit({ intent: "import" })}>
            {t("ads.meta.import")}
          </Button>
        </div>
        {failure ? <p className="text-sm font-medium text-red-600 break-words">{failure}</p> : null}
        {importFailure ? <p className="text-sm font-medium text-red-600 break-words">{importFailure}</p> : null}
        {accounts ? (
          <div className="grid gap-2">
            <p className="text-sm font-semibold">{t("ads.meta.found", { count: accounts.length })}</p>
            <ul className="divide-y divide-line rounded-lg border border-line">
              {accounts.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
                  <span className="font-semibold">{a.name || "—"}</span>
                  <span className="text-muted tabular" dir="ltr">
                    act_{a.id}
                  </span>
                  <span className="text-muted tabular">{a.currency}</span>
                  <Badge tone={a.status === 1 ? "green" : "gray"}>{a.status === 1 ? t("ads.meta.active") : t("ads.meta.inactive")}</Badge>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </Card>
  );
}
