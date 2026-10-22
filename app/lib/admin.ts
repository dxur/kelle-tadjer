import { useEffect, useRef } from "react";
import { useFetcher, useRouteLoaderData } from "react-router";
import { toast } from "~/components/ui";
import { pick, useI18n, type Locale, type Localized, type MessageKey } from "./i18n";
import { formatMoney } from "./money";
import type { AdminUser } from "./server/auth.server";
import type { AdminNotifications } from "./server/notifications.server";

export type AdminData = {
  htmlLocale: Locale;
  admin: AdminUser;
  storeName: string;
  currency: string;
  timezone: string;
  locales: Locale[];
  defaultLocale: Locale;
  newOrders: number;
  notifications: AdminNotifications;
};

export function useAdmin() {
  const data = useRouteLoaderData("routes/admin/layout") as AdminData;
  const { t, locale } = useI18n();
  return {
    ...data,
    t,
    locale,
    money: (minor: number | null | undefined) => formatMoney(minor, data.currency, locale),
    tr: (v: Localized | null | undefined) => pick(v, locale, data.defaultLocale),
    date: (ts: number, withTime = true) =>
      new Intl.DateTimeFormat(locale === "ar" ? "ar-DZ-u-nu-latn" : locale, {
        timeZone: data.timezone,
        dateStyle: "medium",
        ...(withTime ? { timeStyle: "short" } : {}),
      }).format(new Date(ts)),
  };
}

export type ActionResult = { ok: true; message?: string; id?: string } | { ok: false; error: string };

/** A fetcher that posts JSON and toasts the outcome. */
export function useJsonAction(opts: { success?: string; onSuccess?: (d: ActionResult) => void } = {}) {
  const fetcher = useFetcher<ActionResult>();
  const { t } = useI18n();
  const handled = useRef<unknown>(null);
  useEffect(() => {
    const d = fetcher.data as ActionResult | undefined;
    if (fetcher.state !== "idle" || !d || handled.current === d) return;
    handled.current = d;
    if (d.ok) {
      if (opts.success !== "") toast.success(d.message ?? opts.success ?? t("admin.saved"));
      opts.onSuccess?.(d);
    } else {
      const key = `error.${d.error}` as MessageKey;
      const translated = t(key);
      toast.error(translated !== key ? translated : d.error || t("admin.error"));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetcher.state, fetcher.data]);
  return {
    submit: (data: Record<string, unknown>, action?: string) =>
      fetcher.submit(data as never, { method: "post", encType: "application/json", action }),
    busy: fetcher.state !== "idle",
    data: fetcher.data,
  };
}

/** Read a JSON admin action body. */
export async function readJson<T = Record<string, unknown>>(request: Request): Promise<T & { intent?: string }> {
  try {
    return (await request.json()) as T & { intent?: string };
  } catch {
    return {} as T & { intent?: string };
  }
}
