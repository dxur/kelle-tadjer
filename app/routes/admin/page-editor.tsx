import { ChevronDown, Copy, ExternalLink, GripVertical, Plus, Smartphone, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ImageField, ImageList, MoneyInput, PageHeader, SortButtons } from "~/components/admin/kit";
import { FEATURE_ICONS } from "~/components/store/bits";
import { Badge, Button, Card, CardHeader, Field, IconButton, Input, Select, Switch, Textarea } from "~/components/ui";
import { readJson, useAdmin, useJsonAction, type ActionResult } from "~/lib/admin";
import { isLocale, LOCALE_LABELS, LOCALES, parseLocalized, type Locale, type MessageKey } from "~/lib/i18n";
import { BLOCK_TYPES, newBlock } from "~/lib/page-templates";
import { requireAdmin } from "~/lib/server/auth.server";
import { bump } from "~/lib/server/cache.server";
import { all, envOf, first, now } from "~/lib/server/db.server";
import { loadPage } from "~/lib/server/pages.server";
import { DEFAULT_THEME, FONTS } from "~/lib/settings";
import type { Block, BlockType, LandingPage } from "~/lib/types";
import { cn, slugify } from "~/lib/utils";
import type { Route } from "./+types/page-editor";

export async function loader({ params, request, context }: Route.LoaderArgs) {
  const env = envOf(context);
  await requireAdmin(env, request, "marketing.manage");
  const page = await loadPage(env, "id", params.id);
  if (!page) throw new Response("Not found", { status: 404 });
  const products = await all<{ id: string; name: string; price: number; is_active: number }>(
    env.DB,
    "SELECT id, name, price, is_active FROM products ORDER BY sort_order",
  );
  return { page, products: products.map((p) => ({ ...p, name: parseLocalized(p.name) })) };
}

export async function action({ params, request, context }: Route.ActionArgs): Promise<ActionResult> {
  const env = envOf(context);
  await requireAdmin(env, request, "marketing.manage");
  const body = await readJson<{ page: LandingPage }>(request);
  const p = body.page;
  if (!p) return { ok: false, error: "invalid" };
  const slug = slugify(p.slug);
  if (!slug) return { ok: false, error: "slug_required" };
  if (await first(env.DB, "SELECT id FROM pages WHERE slug = ? AND id != ?", slug, params.id)) return { ok: false, error: "slug_taken" };
  const status = ["draft", "published", "archived"].includes(p.status) ? p.status : "draft";
  await env.DB.prepare(
    `UPDATE pages SET slug = ?, title = ?, locale = ?, status = ?, hostname = NULL, product_id = ?, theme = ?, blocks = ?, seo = ?, tracking = ?, updated_at = ? WHERE id = ?`,
  )
    .bind(
      slug,
      (p.title || slug).slice(0, 120),
      isLocale(p.locale) ? p.locale : "ar",
      status,
      p.product_id || null,
      JSON.stringify(p.theme ?? {}),
      JSON.stringify((p.blocks ?? []).slice(0, 60)),
      JSON.stringify(p.seo ?? {}),
      JSON.stringify(p.tracking ?? {}),
      now(),
      params.id,
    )
    .run();
  await bump(env, "pages");
  return { ok: true };
}

type Tab = "blocks" | "settings" | "design" | "tracking";

export default function PageEditor({ loaderData }: Route.ComponentProps) {
  const { t, tr } = useAdmin();
  const [page, setPage] = useState<LandingPage>(loaderData.page);
  const [tab, setTab] = useState<Tab>("blocks");
  const [open, setOpen] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const iframe = useRef<HTMLIFrameElement>(null);
  const save = useJsonAction({ onSuccess: () => setDirty(false) });
  const product = loaderData.products.find((p) => p.id === page.product_id);

  const update = (patch: Partial<LandingPage>) => {
    setPage((p) => ({ ...p, ...patch }));
    setDirty(true);
  };
  const setBlock = (i: number, b: Block) => update({ blocks: page.blocks.map((x, k) => (k === i ? b : x)) });
  const move = (i: number, d: number) => {
    const blocks = [...page.blocks];
    const [x] = blocks.splice(i, 1);
    blocks.splice(i + d, 0, x);
    update({ blocks });
  };

  // stream the draft to the preview iframe
  useEffect(() => {
    const id = setTimeout(() => iframe.current?.contentWindow?.postMessage({ type: "kelle:preview", page }, window.location.origin), 150);
    return () => clearTimeout(id);
  }, [page]);
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (e.origin === window.location.origin && e.data?.type === "kelle:preview-ready") {
        iframe.current?.contentWindow?.postMessage({ type: "kelle:preview", page }, window.location.origin);
      }
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  });
  // warn before leaving with unsaved changes
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);

  const theme = { ...DEFAULT_THEME, ...page.theme };
  const url = `/p/${page.slug}`;

  return (
    <>
      <PageHeader
        back="/admin/pages"
        title={
          <span className="flex items-center gap-2">
            {page.title}
            <Badge tone={page.status === "published" ? "green" : page.status === "archived" ? "amber" : "gray"}>{t(`admin.pageStatus.${page.status}`)}</Badge>
          </span>
        }
        description={<span dir="ltr">{url}</span>}
        actions={
          <>
            {page.status === "published" ? (
              <a href={url} target="_blank" rel="noreferrer" className="inline-flex h-10 items-center gap-2 rounded-lg border border-line bg-surface px-3 text-sm font-semibold">
                <ExternalLink className="size-4" /> {t("admin.view")}
              </a>
            ) : null}
            <Select value={page.status} onChange={(e) => update({ status: e.target.value as LandingPage["status"] })} className="w-auto">
              <option value="draft">{t("admin.pageStatus.draft")}</option>
              <option value="published">{t("admin.pageStatus.published")}</option>
              <option value="archived">{t("admin.pageStatus.archived")}</option>
            </Select>
            <Button loading={save.busy} disabled={!dirty} onClick={() => save.submit({ page })}>
              {t("common.save")}
            </Button>
          </>
        }
      />

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_390px]">
        <div>
          <div className="mb-4 flex gap-1 rounded-lg bg-black/5 p-1">
            {(["blocks", "settings", "design", "tracking"] as Tab[]).map((k) => (
              <button
                key={k}
                onClick={() => setTab(k)}
                className={cn("flex-1 rounded-md px-3 py-1.5 text-sm font-semibold transition", tab === k ? "bg-surface shadow-sm" : "text-muted hover:text-fg")}
              >
                {t(`admin.editor.${k}` as MessageKey)}
              </button>
            ))}
          </div>

          {tab === "blocks" ? (
            <div className="grid gap-2">
              {page.blocks.map((b, i) => (
                <Card key={b.id} className={cn(open === b.id && "ring-2 ring-[var(--accent)]/30")}>
                  <div className="flex items-center gap-2 px-3 py-2">
                    <GripVertical className="size-4 text-muted" />
                    <button className="flex flex-1 items-center gap-2 text-start" onClick={() => setOpen(open === b.id ? null : b.id)}>
                      <span className="text-sm font-semibold">{t(`block.${b.type}` as MessageKey)}</span>
                      <span className="line-clamp-1 text-xs text-muted">{blockSummary(b)}</span>
                      <ChevronDown className={cn("ms-auto size-4 text-muted transition", open === b.id && "rotate-180")} />
                    </button>
                    <SortButtons first={i === 0} last={i === page.blocks.length - 1} onUp={() => move(i, -1)} onDown={() => move(i, 1)} />
                    <IconButton label={t("admin.duplicate")} className="size-7" onClick={() => update({ blocks: [...page.blocks.slice(0, i + 1), { ...structuredClone(b), id: Math.random().toString(36).slice(2, 10) }, ...page.blocks.slice(i + 1)] })}>
                      <Copy className="size-3.5" />
                    </IconButton>
                    <IconButton label={t("common.remove")} className="size-7 hover:text-red-600" onClick={() => update({ blocks: page.blocks.filter((_, k) => k !== i) })}>
                      <Trash2 className="size-3.5" />
                    </IconButton>
                  </div>
                  {open === b.id ? (
                    <div className="border-t border-line p-4">
                      <BlockFields block={b} onChange={(nb) => setBlock(i, nb)} />
                    </div>
                  ) : null}
                </Card>
              ))}
              <AddBlock
                onAdd={(type) => {
                  const b = newBlock(type, page.locale, product?.price ?? 0);
                  update({ blocks: [...page.blocks, b] });
                  setOpen(b.id);
                }}
              />
            </div>
          ) : null}

          {tab === "settings" ? (
            <Card className="grid gap-4 p-5 sm:grid-cols-2">
              <Field label={t("admin.pages.internalName")}>
                <Input value={page.title} onChange={(e) => update({ title: e.target.value })} />
              </Field>
              <Field label={t("admin.slug")} hint={`/p/${page.slug}`}>
                <Input dir="ltr" value={page.slug} onChange={(e) => update({ slug: e.target.value })} />
              </Field>
              <Field label={t("admin.language")}>
                <Select value={page.locale} onChange={(e) => update({ locale: e.target.value as Locale })}>
                  {LOCALES.map((l) => (
                    <option key={l} value={l}>
                      {LOCALE_LABELS[l]}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label={t("admin.product")} hint={t("admin.pages.productHint")}>
                <Select value={page.product_id ?? ""} onChange={(e) => update({ product_id: e.target.value || null })}>
                  <option value="">—</option>
                  {loaderData.products.map((p) => (
                    <option key={p.id} value={p.id}>
                      {tr(p.name)}
                      {p.is_active ? "" : ` (${t("admin.hidden")})`}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label={t("admin.seoTitle")}>
                <Input value={page.seo.title ?? ""} onChange={(e) => update({ seo: { ...page.seo, title: e.target.value } })} />
              </Field>
              <Field label={t("admin.seoDescription")}>
                <Input value={page.seo.description ?? ""} onChange={(e) => update({ seo: { ...page.seo, description: e.target.value } })} />
              </Field>
              <Field label={t("admin.shareImage")}>
                <ImageField value={page.seo.imageUrl ?? null} onChange={(v) => update({ seo: { ...page.seo, imageUrl: v ?? undefined } })} aspect="aspect-[1.91/1] max-w-sm" />
              </Field>
              <Field label={t("admin.settings.favicon")} hint={t("admin.pages.faviconHint")}>
                <ImageField value={page.seo.faviconUrl ?? null} onChange={(v) => update({ seo: { ...page.seo, faviconUrl: v ?? undefined } })} aspect="aspect-square w-24" />
              </Field>
            </Card>
          ) : null}

          {tab === "design" ? (
            <Card className="grid gap-4 p-5 sm:grid-cols-2">
              <p className="text-sm text-muted sm:col-span-2">{t("admin.pages.designHint")}</p>
              {(
                [
                  ["primary", "admin.theme.primary"],
                  ["primaryText", "admin.theme.primaryText"],
                  ["background", "admin.theme.background"],
                  ["surface", "admin.theme.surface"],
                  ["text", "admin.theme.text"],
                  ["muted", "admin.theme.muted"],
                  ["border", "admin.theme.border"],
                ] as const
              ).map(([key, label]) => (
                <Field key={key} label={t(label)}>
                  <div className="flex gap-2">
                    <input
                      type="color"
                      value={theme[key]}
                      onChange={(e) => update({ theme: { ...page.theme, [key]: e.target.value } })}
                      className="h-11 w-12 cursor-pointer rounded-lg border border-line bg-surface p-1"
                    />
                    <Input dir="ltr" value={page.theme[key] ?? ""} placeholder={DEFAULT_THEME[key]} onChange={(e) => update({ theme: { ...page.theme, [key]: e.target.value } })} />
                  </div>
                </Field>
              ))}
              <Field label={t("admin.theme.font")}>
                <Select value={theme.font} onChange={(e) => update({ theme: { ...page.theme, font: e.target.value } })}>
                  {FONTS.map((f) => (
                    <option key={f}>{f}</option>
                  ))}
                </Select>
              </Field>
              <Field label={t("admin.theme.radius")}>
                <Input type="number" min={0} max={32} value={theme.radius} onChange={(e) => update({ theme: { ...page.theme, radius: Number(e.target.value) } })} />
              </Field>
              <Field label={t("admin.theme.maxWidth")}>
                <Input type="number" min={360} max={1200} step={10} value={page.theme.maxWidth ?? 560} onChange={(e) => update({ theme: { ...page.theme, maxWidth: Number(e.target.value) } })} />
              </Field>
              <div className="sm:col-span-2">
                <Button variant="secondary" size="sm" onClick={() => update({ theme: {} })}>
                  {t("admin.resetTheme")}
                </Button>
              </div>
            </Card>
          ) : null}

          {tab === "tracking" ? (
            <Card className="grid gap-4 p-5">
              <Switch
                checked={page.tracking.useStorePixels !== false}
                onChange={(useStorePixels) => update({ tracking: { ...page.tracking, useStorePixels } })}
                label={t("admin.pages.useStorePixels")}
                description={t("admin.pages.useStorePixelsHint")}
              />
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Meta Pixel ID" hint={t("admin.pages.pixelOverride")}>
                  <Input dir="ltr" value={page.tracking.metaPixelId ?? ""} onChange={(e) => update({ tracking: { ...page.tracking, metaPixelId: e.target.value.trim() } })} />
                </Field>
                <Field label="TikTok Pixel ID" hint={t("admin.pages.pixelOverride")}>
                  <Input dir="ltr" value={page.tracking.tiktokPixelId ?? ""} onChange={(e) => update({ tracking: { ...page.tracking, tiktokPixelId: e.target.value.trim() } })} />
                </Field>
              </div>
              <div className="rounded-lg bg-bg p-3 text-xs leading-6 text-muted">
                {t("admin.pages.utmHint")}
                <code className="mt-1 block break-all text-fg" dir="ltr">
                  {url}?utm_source=facebook&utm_campaign=test-1
                </code>
              </div>
            </Card>
          ) : null}
        </div>

        {/* live preview */}
        <div className="hidden xl:block">
          <div className="sticky top-6">
            <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-muted">
              <Smartphone className="size-3.5" /> {t("admin.preview")} {dirty ? <span className="text-amber-600">· {t("admin.unsaved")}</span> : null}
            </p>
            <div className="overflow-hidden rounded-[2rem] border-[10px] border-zinc-900 bg-white shadow-xl">
              <iframe ref={iframe} src={`/admin/preview/${page.id}`} title="preview" className="h-[75vh] w-full" />
            </div>
          </div>
        </div>
      </div>
    </>
  );
}

function blockSummary(b: Block) {
  switch (b.type) {
    case "hero":
    case "text":
    case "features":
    case "reviews":
    case "faq":
    case "countdown":
    case "order_form":
      return b.title;
    case "cta":
      return b.label;
    case "gallery":
      return `${b.images.length} ×`;
    default:
      return "";
  }
}

function AddBlock({ onAdd }: { onAdd: (t: BlockType) => void }) {
  const { t } = useAdmin();
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-xl border border-dashed border-line p-3">
      {open ? (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {BLOCK_TYPES.map((type) => (
            <button
              key={type}
              onClick={() => {
                onAdd(type);
                setOpen(false);
              }}
              className="rounded-lg border border-line bg-surface px-3 py-2.5 text-sm font-semibold transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
            >
              {t(`block.${type}` as MessageKey)}
            </button>
          ))}
        </div>
      ) : (
        <button onClick={() => setOpen(true)} className="flex w-full items-center justify-center gap-2 py-1.5 text-sm font-semibold text-muted hover:text-fg">
          <Plus className="size-4" /> {t("admin.editor.addBlock")}
        </button>
      )}
    </div>
  );
}

/** Editable list helper for blocks with repeated items. */
function ItemList<T>({ items, onChange, render, create, addLabel }: { items: T[]; onChange: (v: T[]) => void; render: (item: T, set: (v: T) => void) => React.ReactNode; create: () => T; addLabel: string }) {
  return (
    <div className="grid gap-2">
      {items.map((it, i) => (
        <div key={i} className="flex gap-2 rounded-lg border border-line bg-bg/50 p-3">
          <div className="grid min-w-0 flex-1 content-start gap-2">{render(it, (v) => onChange(items.map((x, k) => (k === i ? v : x))))}</div>
          <div className="flex flex-col">
            <SortButtons
              first={i === 0}
              last={i === items.length - 1}
              onUp={() => {
                const n = [...items];
                [n[i - 1], n[i]] = [n[i], n[i - 1]];
                onChange(n);
              }}
              onDown={() => {
                const n = [...items];
                [n[i + 1], n[i]] = [n[i], n[i + 1]];
                onChange(n);
              }}
            />
            <IconButton label="remove" className="size-7 hover:text-red-600" onClick={() => onChange(items.filter((_, k) => k !== i))}>
              <Trash2 className="size-3.5" />
            </IconButton>
          </div>
        </div>
      ))}
      <Button type="button" size="sm" variant="ghost" className="justify-self-start" onClick={() => onChange([...items, create()])}>
        <Plus className="size-4" /> {addLabel}
      </Button>
    </div>
  );
}

function BlockFields({ block: b, onChange }: { block: Block; onChange: (b: Block) => void }) {
  const { t, money } = useAdmin();
  const title = (
    <Field label={t("admin.editor.title")}>
      <Input value={"title" in b ? b.title : ""} onChange={(e) => onChange({ ...b, title: e.target.value } as Block)} />
    </Field>
  );
  switch (b.type) {
    case "hero":
      return (
        <div className="grid gap-3">
          <Field label={t("admin.image")}>
            <ImageField value={b.imageUrl || null} onChange={(v) => onChange({ ...b, imageUrl: v ?? "" })} aspect="aspect-[4/3] max-w-xs" />
          </Field>
          {title}
          <Field label={t("admin.editor.subtitle")}>
            <Textarea rows={2} value={b.subtitle} onChange={(e) => onChange({ ...b, subtitle: e.target.value })} />
          </Field>
          <Field label={t("admin.editor.buttonLabel")} hint={t("admin.editor.emptyHides")}>
            <Input value={b.ctaLabel} onChange={(e) => onChange({ ...b, ctaLabel: e.target.value })} />
          </Field>
        </div>
      );
    case "image":
      return (
        <div className="grid gap-3">
          <ImageField value={b.url || null} onChange={(v) => onChange({ ...b, url: v ?? "" })} aspect="aspect-[4/3] max-w-xs" />
          <Field label={t("admin.editor.alt")}>
            <Input value={b.alt} onChange={(e) => onChange({ ...b, alt: e.target.value })} />
          </Field>
        </div>
      );
    case "gallery":
      return <ImageList value={b.images} onChange={(images) => onChange({ ...b, images })} />;
    case "text":
      return (
        <div className="grid gap-3">
          {title}
          <Field label={t("admin.editor.body")}>
            <Textarea rows={6} value={b.body} onChange={(e) => onChange({ ...b, body: e.target.value })} />
          </Field>
          <Field label={t("admin.editor.align")}>
            <Select value={b.align} onChange={(e) => onChange({ ...b, align: e.target.value as "start" | "center" })}>
              <option value="center">{t("admin.editor.center")}</option>
              <option value="start">{t("admin.editor.start")}</option>
            </Select>
          </Field>
        </div>
      );
    case "features":
      return (
        <div className="grid gap-3">
          {title}
          <ItemList
            items={b.items}
            onChange={(items) => onChange({ ...b, items })}
            create={() => ({ icon: "sparkles", title: "", text: "" })}
            addLabel={t("common.add")}
            render={(it, set) => (
              <>
                <div className="flex gap-2">
                  <Select value={it.icon} onChange={(e) => set({ ...it, icon: e.target.value })} className="w-32">
                    {FEATURE_ICONS.map((i) => (
                      <option key={i}>{i}</option>
                    ))}
                  </Select>
                  <Input value={it.title} placeholder={t("admin.editor.title")} onChange={(e) => set({ ...it, title: e.target.value })} />
                </div>
                <Input value={it.text} placeholder={t("admin.editor.subtitle")} onChange={(e) => set({ ...it, text: e.target.value })} />
              </>
            )}
          />
        </div>
      );
    case "reviews":
      return (
        <div className="grid gap-3">
          {title}
          <ItemList
            items={b.items}
            onChange={(items) => onChange({ ...b, items })}
            create={() => ({ name: "", text: "", rating: 5 }) as (typeof b.items)[number]}
            addLabel={t("common.add")}
            render={(it, set) => (
              <>
                <div className="flex gap-2">
                  <Input value={it.name} placeholder={t("admin.name")} onChange={(e) => set({ ...it, name: e.target.value })} />
                  <Select value={it.rating} onChange={(e) => set({ ...it, rating: Number(e.target.value) })} className="w-24">
                    {[5, 4, 3, 2, 1].map((n) => (
                      <option key={n} value={n}>
                        {"★".repeat(n)}
                      </option>
                    ))}
                  </Select>
                </div>
                <Textarea rows={2} value={it.text} onChange={(e) => set({ ...it, text: e.target.value })} />
                <ImageField value={it.imageUrl ?? null} onChange={(v) => set({ ...it, imageUrl: v ?? undefined })} aspect="aspect-square w-20" />
              </>
            )}
          />
        </div>
      );
    case "faq":
      return (
        <div className="grid gap-3">
          {title}
          <ItemList
            items={b.items}
            onChange={(items) => onChange({ ...b, items })}
            create={() => ({ q: "", a: "" })}
            addLabel={t("common.add")}
            render={(it, set) => (
              <>
                <Input value={it.q} placeholder={t("admin.editor.question")} onChange={(e) => set({ ...it, q: e.target.value })} />
                <Textarea rows={2} value={it.a} placeholder={t("admin.editor.answer")} onChange={(e) => set({ ...it, a: e.target.value })} />
              </>
            )}
          />
        </div>
      );
    case "countdown":
      return (
        <div className="grid gap-3 sm:grid-cols-2">
          {title}
          <Field label={t("admin.editor.minutes")} hint={t("admin.editor.countdownHint")}>
            <Input type="number" min={1} value={b.minutes} onChange={(e) => onChange({ ...b, minutes: Number(e.target.value) })} />
          </Field>
        </div>
      );
    case "video":
      return (
        <Field label={t("admin.editor.videoUrl")} hint={t("admin.editor.videoHint")}>
          <Input dir="ltr" value={b.url} onChange={(e) => onChange({ ...b, url: e.target.value })} />
        </Field>
      );
    case "order_form":
      return (
        <div className="grid gap-3">
          {title}
          <Field label={t("admin.editor.buttonLabel")}>
            <Input value={b.buttonLabel} onChange={(e) => onChange({ ...b, buttonLabel: e.target.value })} />
          </Field>
          <Switch checked={b.showOptions} onChange={(showOptions) => onChange({ ...b, showOptions })} label={t("admin.editor.showOptions")} />
          <div>
            <p className="mb-1 text-sm font-medium">{t("admin.editor.offers")}</p>
            <p className="mb-2 text-xs text-muted">{t("admin.editor.offersHint")}</p>
            <ItemList
              items={b.offers}
              onChange={(offers) => onChange({ ...b, offers })}
              create={() => ({ qty: (b.offers.at(-1)?.qty ?? 0) + 1, price: 0, label: "" }) as (typeof b.offers)[number]}
              addLabel={t("admin.editor.addOffer")}
              render={(o, set) => (
                <div className="grid items-start gap-x-2 gap-y-2.5 sm:grid-cols-[88px_minmax(0,1fr)]">
                  <label className="grid gap-1">
                    <span className="text-xs font-medium text-muted">{t("landing.quantity")}</span>
                    <Input type="number" min={1} value={o.qty} onChange={(e) => set({ ...o, qty: Math.max(1, Number(e.target.value)) })} />
                  </label>
                  <label className="grid gap-1">
                    <span className="text-xs font-medium text-muted">
                      {t("admin.editor.offerPrice")}
                      {o.qty > 1 && o.price ? <span className="ms-1 font-normal">· {t("admin.editor.perPiece", { price: money(Math.round(o.price / o.qty)) })}</span> : null}
                    </span>
                    <MoneyInput value={o.price} onChange={(v) => set({ ...o, price: v ?? 0 })} />
                  </label>
                  <label className="grid gap-1 sm:col-span-2 sm:grid-cols-2 sm:gap-2">
                    <span className="grid gap-1">
                      <span className="text-xs font-medium text-muted">{t("admin.editor.offerLabel")}</span>
                      <Input value={o.label} placeholder={t("landing.pieces", { count: o.qty })} onChange={(e) => set({ ...o, label: e.target.value })} />
                    </span>
                    <span className="grid gap-1">
                      <span className="text-xs font-medium text-muted">{t("admin.editor.badge")}</span>
                      <Input value={o.badge ?? ""} onChange={(e) => set({ ...o, badge: e.target.value || undefined })} />
                    </span>
                  </label>
                </div>
              )}
            />
          </div>
          <Field label={t("admin.editor.thankYou")}>
            <Textarea rows={2} value={b.thankYou} onChange={(e) => onChange({ ...b, thankYou: e.target.value })} />
          </Field>
        </div>
      );
    case "cta":
      return (
        <div className="grid gap-3">
          <Field label={t("admin.editor.buttonLabel")}>
            <Input value={b.label} onChange={(e) => onChange({ ...b, label: e.target.value })} />
          </Field>
          <Switch checked={b.sticky} onChange={(sticky) => onChange({ ...b, sticky })} label={t("admin.editor.sticky")} description={t("admin.editor.stickyHint")} />
        </div>
      );
    case "html":
      return (
        <Field label="HTML" hint={t("admin.editor.htmlHint")}>
          <Textarea dir="ltr" rows={8} className="font-mono text-xs" value={b.html} onChange={(e) => onChange({ ...b, html: e.target.value })} />
        </Field>
      );
    case "spacer":
      return (
        <Field label={t("admin.editor.height")}>
          <Input type="number" min={0} max={400} value={b.size} onChange={(e) => onChange({ ...b, size: Number(e.target.value) })} />
        </Field>
      );
  }
}
