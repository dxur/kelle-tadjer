import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, ImagePlus, Trash2, TrendingDown, TrendingUp } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import { IconButton, Input, Spinner, toast } from "~/components/ui";
import { useAdmin } from "~/lib/admin";
import { LOCALE_LABELS, type Locale, type Localized } from "~/lib/i18n";
import { currencyLabel, toMajor, toMinor } from "~/lib/money";
import { thumbUrl } from "~/lib/images";
import { cn } from "~/lib/utils";

export function PageHeader({ title, description, actions, back }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; back?: string }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div className="flex min-w-0 items-start gap-3">
        {back ? (
          <Link
            to={back}
            aria-label="Back"
            className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-lg border border-line bg-surface text-muted shadow-sm transition hover:border-primary/30 hover:text-primary"
          >
            <ChevronLeft className="size-4 rtl:rotate-180" />
          </Link>
        ) : null}
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight">{title}</h1>
          {description ? <p className="mt-1 text-sm text-muted">{description}</p> : null}
        </div>
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

/** Tabs for editing a translatable value, one input per enabled locale. */
export function LocalizedInput({
  value,
  onChange,
  multiline,
  rows = 3,
  placeholder,
}: {
  value: Localized;
  onChange: (v: Localized) => void;
  multiline?: boolean;
  rows?: number;
  placeholder?: string;
}) {
  const { locales, defaultLocale } = useAdmin();
  const [active, setActive] = useState<Locale>(defaultLocale);
  const current = locales.includes(active) ? active : locales[0];
  const common = {
    value: value[current] ?? "",
    dir: current === "ar" ? "rtl" : "ltr",
    placeholder: current === defaultLocale ? placeholder : value[defaultLocale] || placeholder,
    className: "field rounded-t-none",
  } as const;
  return (
    <div>
      {locales.length > 1 ? (
        <div className="flex gap-1">
          {locales.map((l) => (
            <button
              key={l}
              type="button"
              onClick={() => setActive(l)}
              className={cn(
                "relative -mb-px rounded-t-md border border-b-0 px-2.5 py-1 text-xs font-semibold",
                l === current ? "border-line bg-surface text-fg" : "border-transparent text-muted hover:text-fg",
              )}
            >
              {LOCALE_LABELS[l]}
              {!value[l] ? <span className="ms-1 inline-block size-1.5 rounded-full bg-amber-400 align-middle" title="missing" /> : null}
            </button>
          ))}
        </div>
      ) : null}
      {multiline ? (
        <textarea {...common} rows={rows} onChange={(e) => onChange({ ...value, [current]: e.target.value })} />
      ) : (
        <input {...common} onChange={(e) => onChange({ ...value, [current]: e.target.value })} />
      )}
    </div>
  );
}

/** Money input: shows major units, stores minor units. */
export function MoneyInput({ value, onChange, placeholder, nullable }: { value: number | null; onChange: (v: number | null) => void; placeholder?: string; nullable?: boolean }) {
  const { currency, locale } = useAdmin();
  const [text, setText] = useState(value == null ? "" : String(toMajor(value)));
  // follow external changes (bulk edits, resets) without fighting the user's typing
  useEffect(() => {
    const current = text === "" ? null : toMinor(text);
    if (current !== value && !(current === null && value === 0 && !nullable)) setText(value == null ? "" : String(toMajor(value)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <div className="relative">
      {/* follows the page direction: number at the start, currency at the end (left in Arabic) */}
      <Input
        inputMode="decimal"
        dir={locale === "ar" ? "rtl" : "ltr"}
        value={text}
        placeholder={placeholder}
        onChange={(e) => {
          const v = e.target.value.replace(/[^\d.,]/g, "");
          setText(v);
          onChange(v === "" ? (nullable ? null : 0) : toMinor(v));
        }}
        className="pe-12 text-start tabular"
      />
      <span className="pointer-events-none absolute inset-y-0 grid place-items-center text-xs text-muted [inset-inline-end:0.75rem]">{currencyLabel(currency, locale)}</span>
    </div>
  );
}

// ───────── Images ─────────
const RESIZABLE = /^image\/(jpeg|png|webp)$/;

/** Resize in the browser before upload: keeps R2 small and pages fast. */
async function downscale(file: File, max: number, quality: number, force = false): Promise<Blob> {
  if (!RESIZABLE.test(file.type)) return file;
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
  if (scale === 1 && file.size < 400_000 && !force) return file;
  const canvas = new OffscreenCanvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas.convertToBlob({ type: "image/webp", quality });
}

async function sha256Hex(file: Blob) {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function uploadFile(file: File): Promise<string> {
  // Same image uploaded before? Reuse it instead of storing (and uploading) a second copy.
  const hash = await sha256Hex(file).catch(() => null);
  if (hash) {
    const probe = new FormData();
    probe.set("hash", hash);
    const res = await fetch("/api/upload", { method: "POST", body: probe });
    const found = (await res.json().catch(() => ({}))) as { url?: string };
    if (res.ok && found.url) return found.url;
  }

  const blob = await downscale(file, 1600, 0.85).catch(() => file);
  const fd = new FormData();
  if (hash) fd.set("hash", hash);
  const name = blob === file ? file.name : file.name.replace(/\.\w+$/, ".webp");
  fd.set("file", new File([blob], name, { type: blob.type || file.type }));
  // 640px companion for product cards and thumbnails (same format as the main file)
  if (RESIZABLE.test(blob.type)) {
    const thumb = await downscale(new File([blob], name, { type: blob.type }), 640, 0.8, true).catch(() => null);
    if (thumb && thumb.type === blob.type) fd.set("thumb", new File([thumb], name, { type: thumb.type }));
  }
  const res = await fetch("/api/upload", { method: "POST", body: fd });
  const data = (await res.json()) as { url?: string; error?: string };
  if (!res.ok || !data.url) throw new Error(data.error ?? "upload_failed");
  return data.url;
}

export function useUploader() {
  const { t } = useAdmin();
  const [busy, setBusy] = useState(false);
  const upload = async (files: FileList | File[]): Promise<string[]> => {
    setBusy(true);
    try {
      const urls: string[] = [];
      for (const f of Array.from(files)) urls.push(await uploadFile(f));
      return urls;
    } catch (e) {
      toast.error(`${t("admin.uploadFailed")}: ${e instanceof Error ? e.message : ""}`);
      return [];
    } finally {
      setBusy(false);
    }
  };
  return { upload, busy };
}

export function ImageField({ value, onChange, aspect = "aspect-video", accept = "image/*" }: { value: string | null; onChange: (v: string | null) => void; aspect?: string; accept?: string }) {
  const { t } = useAdmin();
  const { upload, busy } = useUploader();
  const ref = useRef<HTMLInputElement>(null);
  return (
    <div className={cn("group relative overflow-hidden rounded-lg border border-dashed border-line bg-bg", aspect)}>
      {value ? (
        <>
          {value.endsWith(".mp4") ? <video src={value} className="size-full object-cover" /> : <img src={value} alt="" className="size-full object-contain" />}
          <div className="absolute top-2 flex gap-1 opacity-0 transition group-hover:opacity-100 [inset-inline-end:0.5rem]">
            <IconButton label={t("common.remove")} onClick={() => onChange(null)} className="bg-white/90 text-red-600 shadow">
              <Trash2 className="size-4" />
            </IconButton>
          </div>
        </>
      ) : (
        <button type="button" onClick={() => ref.current?.click()} className="grid size-full place-items-center text-sm text-muted hover:text-fg">
          {busy ? (
            <Spinner />
          ) : (
            <span className="grid justify-items-center gap-1">
              <ImagePlus className="size-6" />
              {t("admin.upload")}
            </span>
          )}
        </button>
      )}
      <input
        ref={ref}
        type="file"
        accept={accept}
        hidden
        onChange={async (e) => {
          const [url] = e.target.files ? await upload(e.target.files) : [];
          if (url) onChange(url);
          e.target.value = "";
        }}
      />
    </div>
  );
}

/** Ordered image list with upload, reorder and remove. */
export function ImageList({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const { t } = useAdmin();
  const { upload, busy } = useUploader();
  const ref = useRef<HTMLInputElement>(null);
  const move = (i: number, d: number) => {
    const next = [...value];
    const [x] = next.splice(i, 1);
    next.splice(i + d, 0, x);
    onChange(next);
  };
  return (
    <div className="grid grid-cols-3 gap-3 sm:grid-cols-4 md:grid-cols-5">
      {value.map((url, i) => (
        <div key={url + i} className="group relative aspect-square overflow-hidden rounded-lg border border-line bg-bg">
          <img src={thumbUrl(url)!} alt="" className="size-full object-cover" />
          {i === 0 ? <span className="absolute top-1.5 rounded bg-black/70 px-1.5 text-[10px] font-bold text-white [inset-inline-start:0.375rem]">{t("admin.cover")}</span> : null}
          <div className="absolute inset-x-0 bottom-0 flex justify-between bg-gradient-to-t from-black/60 to-transparent p-1 opacity-0 transition group-hover:opacity-100 max-md:opacity-100">
            <div className="flex">
              <IconButton label="←" disabled={i === 0} onClick={() => move(i, -1)} className="size-7 text-white hover:bg-white/20 hover:text-white">
                <ChevronLeft className="size-4 rtl:rotate-180" />
              </IconButton>
              <IconButton label="→" disabled={i === value.length - 1} onClick={() => move(i, 1)} className="size-7 text-white hover:bg-white/20 hover:text-white">
                <ChevronRight className="size-4 rtl:rotate-180" />
              </IconButton>
            </div>
            <IconButton label={t("common.remove")} onClick={() => onChange(value.filter((_, k) => k !== i))} className="size-7 text-white hover:bg-red-600 hover:text-white">
              <Trash2 className="size-3.5" />
            </IconButton>
          </div>
        </div>
      ))}
      <button
        type="button"
        onClick={() => ref.current?.click()}
        className="grid aspect-square place-items-center rounded-lg border border-dashed border-line text-sm text-muted transition hover:border-fg/30 hover:text-fg"
      >
        {busy ? <Spinner /> : <ImagePlus className="size-6" />}
      </button>
      <input
        ref={ref}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={async (e) => {
          const urls = e.target.files ? await upload(e.target.files) : [];
          const fresh = [...new Set(urls)].filter((u) => !value.includes(u));
          if (fresh.length) onChange([...value, ...fresh]);
          e.target.value = "";
        }}
      />
    </div>
  );
}

// ───────── Metrics ─────────
export function StatCard({
  label,
  value,
  sub,
  delta,
  invert,
  hint,
}: {
  label: ReactNode;
  value: ReactNode;
  sub?: ReactNode;
  delta?: number | null; // relative change vs previous period
  invert?: boolean; // lower is better
  hint?: string;
}) {
  const good = delta != null && (invert ? delta < 0 : delta > 0);
  return (
    <div className="card p-4" title={hint}>
      <p className="text-xs font-medium text-muted">{label}</p>
      <p className="mt-1.5 text-2xl font-bold tracking-tight tabular">{value}</p>
      <div className="mt-1 flex min-h-5 flex-wrap items-center gap-x-2 text-xs">
        {delta != null && Number.isFinite(delta) ? (
          <span className={cn("inline-flex items-center gap-0.5 font-semibold", delta === 0 ? "text-muted" : good ? "text-emerald-600" : "text-red-600")}>
            {delta > 0 ? <TrendingUp className="size-3.5" /> : delta < 0 ? <TrendingDown className="size-3.5" /> : null}
            {delta > 0 ? "+" : ""}
            {(delta * 100).toFixed(0)}%
          </span>
        ) : null}
        {sub ? <span className="text-muted">{sub}</span> : null}
      </div>
    </div>
  );
}

export function change(current: number | null, previous: number | null) {
  if (current == null || previous == null || previous === 0) return null;
  return (current - previous) / Math.abs(previous);
}

export function Pagination({ page, pages, total }: { page: number; pages: number; total: number }) {
  const [params] = useSearchParams();
  const { t } = useAdmin();
  const link = (p: number) => {
    const next = new URLSearchParams(params);
    next.set("page", String(p));
    return `?${next}`;
  };
  if (pages <= 1) return <p className="px-4 py-3 text-xs text-muted">{t("admin.results", { count: total })}</p>;
  return (
    <div className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
      <span className="text-xs text-muted">{t("admin.results", { count: total })}</span>
      <div className="flex items-center gap-1">
        <Link to={link(page - 1)} aria-disabled={page <= 1} className={cn("grid size-8 place-items-center rounded-md border border-line", page <= 1 && "pointer-events-none opacity-40")}>
          <ChevronLeft className="size-4 rtl:rotate-180" />
        </Link>
        <span className="px-2 tabular">
          {page} / {pages}
        </span>
        <Link to={link(page + 1)} aria-disabled={page >= pages} className={cn("grid size-8 place-items-center rounded-md border border-line", page >= pages && "pointer-events-none opacity-40")}>
          <ChevronRight className="size-4 rtl:rotate-180" />
        </Link>
      </div>
    </div>
  );
}

export function SortButtons({ onUp, onDown, first, last }: { onUp: () => void; onDown: () => void; first: boolean; last: boolean }) {
  return (
    <div className="flex">
      <IconButton label="up" onClick={onUp} disabled={first} className="size-7">
        <ArrowUp className="size-3.5" />
      </IconButton>
      <IconButton label="down" onClick={onDown} disabled={last} className="size-7">
        <ArrowDown className="size-3.5" />
      </IconButton>
    </div>
  );
}

export const th = "px-4 py-2.5 text-start text-xs font-semibold text-muted whitespace-nowrap";
export const td = "px-4 py-3 align-middle";

/**
 * Filter tabs above a list (orders, shipments, production, suppliers): links, so the filter lives
 * in the URL. Use this everywhere so list screens look the same — don't hand-roll tab styles.
 */
export function TabStrip({ tabs }: { tabs: Array<{ key: string; to: string; label: ReactNode; count?: number; active: boolean }> }) {
  return (
    <nav className="-mx-4 mb-4 flex gap-1 overflow-x-auto px-4 pb-1 md:mx-0 md:px-0">
      {tabs.map((tab) => (
        <Link
          key={tab.key}
          to={tab.to}
          aria-current={tab.active ? "page" : undefined}
          className={cn(
            "flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-semibold whitespace-nowrap transition",
            tab.active ? "bg-primary text-on-primary" : "text-muted hover:bg-black/5 hover:text-fg",
          )}
        >
          {tab.label}
          {tab.count != null ? <span className="tabular opacity-70">{tab.count}</span> : null}
        </Link>
      ))}
    </nav>
  );
}
