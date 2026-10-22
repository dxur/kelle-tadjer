import { AlertTriangle, CheckCircle2, CreditCard, Mail, MessageCircle, Phone, RefreshCw, ShieldOff } from "lucide-react";
import { PageHeader } from "~/components/admin/kit";
import { Badge, Button, Card, CardHeader } from "~/components/ui";
import { readJson, useAdmin, useJsonAction, type ActionResult } from "~/lib/admin";
import { requireAdmin } from "~/lib/server/auth.server";
import { envOf } from "~/lib/server/db.server";
import { checkPlatform, daysLeft, getPlatformState, isLocked, isManaged, type PlatformStatus } from "~/lib/server/platform.server";
import { cn, waNumber } from "~/lib/utils";
import type { Route } from "./+types/billing";

export async function loader({ request, context }: Route.LoaderArgs) {
  const env = envOf(context);
  await requireAdmin(env, request, undefined, { allowLocked: true });
  const state = await getPlatformState(env);
  return { state, managed: isManaged(env), locked: isLocked(state), daysLeft: daysLeft(state), host: new URL(request.url).host };
}

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const env = envOf(context);
  await requireAdmin(env, request, undefined, { allowLocked: true });
  const body = await readJson(request);
  if (body.intent !== "check") return { ok: false, error: "unknown_intent" };
  const state = await checkPlatform(env, new URL(request.url).host);
  if (state.lastError) return { ok: false, error: state.lastError };
  return { ok: true, message: isLocked(state) ? undefined : "✓" };
}

const TONE: Record<PlatformStatus, string> = {
  active: "green",
  trial: "blue",
  pending: "gray",
  unmanaged: "gray",
  expired: "red",
  suspended: "red",
};

export default function Billing({ loaderData }: Route.ComponentProps) {
  const { state, managed, locked, daysLeft, host } = loaderData;
  const { t, date } = useAdmin();
  const check = useJsonAction({ success: t("admin.billing.upToDate") });
  const p = state.payment;
  const hasPayment = Boolean(p.instructions || p.url || p.whatsapp || p.email || p.phone || p.amount);
  const urgent = daysLeft != null && daysLeft <= 7;

  return (
    <>
      <PageHeader title={t("admin.nav.billing")} description={t("admin.billing.description")} />

      {locked ? (
        <div className="mb-5 flex gap-3 rounded-[var(--radius)] border border-red-200 bg-red-50 p-4 text-red-800">
          <ShieldOff className="mt-0.5 size-5 shrink-0" />
          <div>
            <p className="font-bold">{t("admin.billing.lockedTitle")}</p>
            <p className="text-sm">{t("admin.billing.lockedText")}</p>
          </div>
        </div>
      ) : null}

      {!managed ? (
        <Card className="p-6">
          <p className="font-semibold">{t("admin.billing.unmanagedTitle")}</p>
          <p className="mt-1 text-sm text-muted">{t("admin.billing.unmanagedText")}</p>
        </Card>
      ) : (
        <div className="grid gap-5 lg:grid-cols-[1fr_1fr]">
          <Card>
            <CardHeader
              title={t("admin.billing.subscription")}
              actions={<Badge tone={TONE[state.status]}>{t(`admin.billing.status.${state.status}`)}</Badge>}
            />
            <div className="grid gap-5 p-5">
              <div className="flex items-end gap-4">
                <div>
                  <p className="text-xs font-medium text-muted">{t("admin.billing.daysLeft")}</p>
                  <p className={cn("text-5xl font-bold tracking-tight tabular", locked ? "text-red-600" : urgent ? "text-amber-600" : "text-fg")}>
                    {locked ? 0 : daysLeft == null ? "—" : Math.max(0, daysLeft)}
                  </p>
                </div>
                {state.expiresAt ? (
                  <p className="pb-2 text-sm text-muted">
                    {t("admin.billing.expiresOn", { date: date(state.expiresAt, false) })}
                    {state.graceDays ? ` · ${t("admin.billing.grace", { count: state.graceDays })}` : ""}
                  </p>
                ) : null}
              </div>
              <dl className="grid gap-2 text-sm">
                <div className="flex justify-between">
                  <dt className="text-muted">{t("admin.billing.plan")}</dt>
                  <dd className="font-semibold">{state.plan ?? "—"}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted">{t("admin.billing.domain")}</dt>
                  <dd dir="ltr">{host}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted">{t("admin.billing.lastCheck")}</dt>
                  <dd>{state.checkedAt ? date(state.checkedAt) : t("admin.billing.never")}</dd>
                </div>
              </dl>
              {state.message ? (
                <p dir="auto" className="rounded-lg bg-bg p-3 text-start text-sm whitespace-pre-line">
                  {state.message}
                </p>
              ) : null}
              {state.lastError ? (
                <p className="flex items-center gap-2 text-xs text-amber-700">
                  <AlertTriangle className="size-4" /> {t("admin.billing.checkFailed")}: {state.lastError}
                </p>
              ) : null}
              <Button variant="accent" loading={check.busy} onClick={() => check.submit({ intent: "check" })} className="justify-self-start">
                <RefreshCw className="size-4" /> {t("admin.billing.checkNow")}
              </Button>
            </div>
          </Card>

          <Card>
            <CardHeader title={t("admin.billing.payment")} description={t("admin.billing.paymentHint")} />
            <div className="grid gap-4 p-5">
              {p.amount ? (
                <p dir="auto" className="text-start text-2xl font-bold tabular">
                  {p.amount}
                </p>
              ) : null}
              {p.instructions ? (
                <p dir="auto" className="text-start text-sm leading-7 whitespace-pre-line">
                  {p.instructions}
                </p>
              ) : null}
              {!hasPayment ? <p className="text-sm text-muted">{t("admin.billing.noPaymentInfo")}</p> : null}
              <div className="flex flex-wrap gap-2">
                {p.url ? (
                  <a href={p.url} target="_blank" rel="noreferrer" className="inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-semibold text-on-primary">
                    <CreditCard className="size-4" /> {t("admin.billing.payOnline")}
                  </a>
                ) : null}
                {p.whatsapp ? (
                  <a
                    href={`https://wa.me/${waNumber(p.whatsapp)}?text=${encodeURIComponent(t("admin.billing.waMessage", { host }))}`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#25D366] px-4 text-sm font-semibold text-white"
                  >
                    <MessageCircle className="size-4" /> WhatsApp
                  </a>
                ) : null}
                {p.email ? (
                  <a href={`mailto:${p.email}?subject=${encodeURIComponent(`Tadjer – ${host}`)}`} className="inline-flex h-10 items-center gap-2 rounded-lg border border-line bg-surface px-4 text-sm font-semibold">
                    <Mail className="size-4" /> {p.email}
                  </a>
                ) : null}
                {p.phone ? (
                  <a href={`tel:${p.phone}`} dir="ltr" className="inline-flex h-10 items-center gap-2 rounded-lg border border-line bg-surface px-4 text-sm font-semibold">
                    <Phone className="size-4" /> {p.phone}
                  </a>
                ) : null}
              </div>
              <p className="flex items-center gap-2 border-t border-line pt-4 text-xs text-muted">
                <CheckCircle2 className="size-4 text-emerald-600" /> {t("admin.billing.afterPaying")}
              </p>
            </div>
          </Card>
        </div>
      )}
    </>
  );
}
