import {
  AlertTriangle,
  BarChart3,
  Bell,
  Check,
  ChevronDown,
  Contact,
  CreditCard,
  ExternalLink,
  FileStack,
  FolderTree,
  Factory,
  Globe,
  Handshake,
  Layers,
  PackageCheck,
  Plug,
  Receipt,
  Wallet,
  Lock,
  LogOut,
  Megaphone,
  Menu,
  Package,
  PackageX,
  Search,
  Settings,
  ShoppingCart,
  Truck,
  UserRound,
  Users,
  X,
  Target,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Form, isRouteErrorResponse, Link, NavLink, Outlet, useFetcher, useLocation, useNavigate, useRouteLoaderData } from "react-router";
import { Dropdown } from "~/components/ui";
import { useAdmin, type AdminData } from "~/lib/admin";
import { I18nContext, LOCALE_LABELS, LOCALES, makeI18n, pick, type MessageKey } from "~/lib/i18n";
import { requireAdmin } from "~/lib/server/auth.server";
import { envOf } from "~/lib/server/db.server";
import { getNotifications, type AdminNotifications } from "~/lib/server/notifications.server";
import { getSettings } from "~/lib/server/settings.server";
import { fontHref } from "~/lib/settings";
import { cn } from "~/lib/utils";
import { can, ORDERS_ACCESS, type Permission } from "~/lib/permissions";
import type { Route } from "./+types/layout";

export async function loader({ request, context }: Route.LoaderArgs) {
  const env = envOf(context);
  // Child routes enforce the subscription lock themselves; the shell must render for /admin/billing.
  const admin = await requireAdmin(env, request, undefined, { allowLocked: true });
  const [settings, notifications] = await Promise.all([getSettings(env), getNotifications(env)]);
  return {
    htmlLocale: admin.locale,
    admin,
    storeName: pick(settings.name, admin.locale, settings.defaultLocale),
    currency: settings.currency,
    timezone: settings.timezone,
    locales: settings.locales,
    defaultLocale: settings.defaultLocale,
    newOrders: notifications.newOrders,
    notifications,
  } satisfies AdminData;
}

/**
 * The admin is rendered in the browser, not on the server: the server only runs the loaders (auth,
 * data) and sends a lightweight skeleton. This keeps admin page loads well inside the 10 ms CPU
 * budget of the Workers free plan (a full server render of a 50-row table costs ~15 ms).
 */
export async function clientLoader({ serverLoader }: Route.ClientLoaderArgs) {
  return serverLoader();
}
clientLoader.hydrate = true as const;

export function HydrateFallback() {
  return (
    <div className="admin-theme flex min-h-dvh bg-bg">
      <link rel="stylesheet" href={fontHref("IBM Plex Sans Arabic")} precedence="default" />
      <link rel="icon" href="/brand/tadjer-mark.svg" type="image/svg+xml" />
      <aside className="hidden w-64 shrink-0 border-e border-line bg-surface p-5 lg:block">
        <img src="/brand/tadjer-wordmark.svg" alt="Tadjer" className="h-7 w-auto" />
        <div className="mt-8 grid gap-3">
          {Array.from({ length: 9 }, (_, i) => (
            <div key={i} className="h-7 animate-pulse rounded-lg bg-slate-100" style={{ width: `${60 + ((i * 17) % 35)}%` }} />
          ))}
        </div>
      </aside>
      <div className="flex-1">
        <div className="h-16 border-b border-line bg-surface" />
        <div className="mx-auto grid max-w-7xl gap-4 p-6 md:p-8">
          <div className="h-8 w-48 animate-pulse rounded-lg bg-slate-200/70" />
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {Array.from({ length: 4 }, (_, i) => (
              <div key={i} className="h-24 animate-pulse rounded-xl bg-white" />
            ))}
          </div>
          <div className="h-80 animate-pulse rounded-xl bg-white" />
        </div>
      </div>
    </div>
  );
}

export const meta: Route.MetaFunction = ({ data }) => [
  { title: data ? `Tadjer · ${data.storeName}` : "Tadjer" },
  { name: "robots", content: "noindex" },
];

/** `need`: "owner", or any one of the listed permissions. No `need` = everyone. */
type NavItem = { to: string; label: MessageKey; icon: typeof Package; end?: boolean; need?: "owner" | Permission[] };
const NAV: Array<{ group: MessageKey; items: NavItem[] }> = [
  {
    group: "admin.nav.group.sales",
    items: [
      { to: "/admin", label: "admin.nav.dashboard", icon: BarChart3, end: true, need: ["dashboard.view"] },
      { to: "/admin/orders", label: "admin.nav.orders", icon: ShoppingCart, need: ORDERS_ACCESS },
      { to: "/admin/shipments", label: "admin.nav.shipments", icon: PackageCheck, need: ["orders.fulfill", "shipping.manage"] },
      { to: "/admin/customers", label: "admin.nav.customers", icon: Contact, need: ["orders.view_all"] },
    ],
  },
  {
    group: "admin.nav.group.money",
    items: [
      { to: "/admin/finance", label: "admin.nav.finance", icon: Wallet, need: ["finance.view"] },
      { to: "/admin/expenses", label: "admin.nav.expenses", icon: Receipt, need: ["finance.view"] },
      { to: "/admin/profitability", label: "admin.nav.profitability", icon: Target, need: ["finance.view"] },
    ],
  },
  {
    group: "admin.nav.group.production",
    items: [
      { to: "/admin/production", label: "admin.nav.production", icon: Factory, need: ["production.manage"] },
      { to: "/admin/materials", label: "admin.nav.materials", icon: Layers, need: ["production.manage"] },
      { to: "/admin/suppliers", label: "admin.nav.suppliers", icon: Handshake, need: ["production.manage", "finance.manage"] },
    ],
  },
  {
    group: "admin.nav.group.catalog",
    items: [
      { to: "/admin/products", label: "admin.nav.products", icon: Package, need: ["catalog.manage"] },
      { to: "/admin/categories", label: "admin.nav.categories", icon: FolderTree, need: ["catalog.manage"] },
    ],
  },
  {
    group: "admin.nav.group.growth",
    items: [
      { to: "/admin/pages", label: "admin.nav.pages", icon: FileStack, need: ["marketing.manage"] },
      { to: "/admin/marketing", label: "admin.nav.marketing", icon: Megaphone, need: ["marketing.manage"] },
    ],
  },
  {
    group: "admin.nav.group.store",
    items: [
      { to: "/admin/shipping", label: "admin.nav.shipping", icon: Truck, need: ["shipping.manage"] },
      { to: "/admin/settings", label: "admin.nav.settings", icon: Settings, need: "owner" },
      { to: "/admin/api", label: "admin.nav.api", icon: Plug, need: "owner" },
      { to: "/admin/team", label: "admin.nav.team", icon: Users },
      { to: "/admin/billing", label: "admin.nav.billing", icon: CreditCard },
    ],
  },
];

export default function AdminLayout({ loaderData }: Route.ComponentProps) {
  const i18n = makeI18n(loaderData.admin.locale);
  return (
    <I18nContext.Provider value={i18n}>
      <link rel="stylesheet" href={fontHref("IBM Plex Sans Arabic")} precedence="default" />
      <link rel="icon" href="/brand/tadjer-mark.svg" type="image/svg+xml" />
      <div className="admin-theme min-h-dvh bg-bg text-fg">
        <Shell>
          <Outlet />
        </Shell>
      </div>
    </I18nContext.Provider>
  );
}

/** Live notification data: SSR value first, then refreshed every minute and on tab focus. */
function useLiveNotifications(initial: AdminNotifications) {
  const fetcher = useFetcher<AdminNotifications>();
  useEffect(() => {
    const load = () => document.visibilityState === "visible" && fetcher.load("/admin/notifications");
    const id = setInterval(load, 60_000);
    document.addEventListener("visibilitychange", load);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", load);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return fetcher.data ?? initial;
}

function Shell({ children }: { children: React.ReactNode }) {
  const data = useAdmin();
  const [open, setOpen] = useState(false);
  const location = useLocation();
  useEffect(() => setOpen(false), [location.pathname]);
  const notifications = useLiveNotifications(data.notifications);

  return (
    <div className="flex min-h-dvh">
      <aside className="sticky top-0 hidden h-dvh w-64 shrink-0 border-e border-line bg-surface lg:block">
        <Sidebar notifications={notifications} />
      </aside>
      <div className={cn("fixed inset-0 z-50 lg:hidden", !open && "pointer-events-none")}>
        <div className={cn("absolute inset-0 bg-slate-900/40 transition-opacity", open ? "opacity-100" : "opacity-0")} onClick={() => setOpen(false)} />
        <aside
          className={cn(
            "absolute inset-y-0 w-72 bg-surface shadow-xl transition-transform [inset-inline-start:0]",
            open ? "translate-x-0" : "ltr:-translate-x-full rtl:translate-x-full",
          )}
        >
          <button onClick={() => setOpen(false)} className="absolute top-4 grid size-8 place-items-center rounded-lg text-muted hover:bg-black/5 [inset-inline-end:0.75rem]" aria-label="close">
            <X className="size-4" />
          </button>
          <Sidebar notifications={notifications} />
        </aside>
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <Header onMenu={() => setOpen(true)} notifications={notifications} />
        {notifications.platform.managed && !notifications.platform.locked && notifications.platform.daysLeft != null && notifications.platform.daysLeft <= 7 ? (
          <Link to="/admin/billing" className="flex items-center justify-center gap-2 bg-amber-50 px-4 py-2 text-center text-sm font-medium text-amber-900 hover:bg-amber-100">
            <CreditCard className="size-4" />
            {data.t("admin.header.subscriptionEnds", { count: Math.max(0, notifications.platform.daysLeft) })}
          </Link>
        ) : null}
        <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 md:px-8 md:py-8">{children}</main>
      </div>
    </div>
  );
}

function Sidebar({ notifications }: { notifications: AdminNotifications }) {
  const { admin, t } = useAdmin();
  const days = notifications.platform.daysLeft;
  return (
    <nav className="flex h-full flex-col">
      <Link to="/admin" className="flex h-16 shrink-0 items-center px-5">
        <img src="/brand/tadjer-wordmark.svg" alt="Tadjer" className="h-7 w-auto" />
      </Link>
      <div className="flex-1 overflow-y-auto px-3 pb-4">
        {NAV.map((section) => {
          const items = section.items.filter(
            (n) => !n.need || (n.need === "owner" ? admin.role === "owner" : n.need.some((p) => can(admin, p))),
          );
          if (!items.length) return null;
          return (
            <div key={section.group} className="mt-4 first:mt-1">
              <p className="px-3 pb-1.5 text-[11px] font-semibold tracking-wide text-muted/80 uppercase">{t(section.group)}</p>
              {items.map((n) =>
                notifications.platform.locked && n.to !== "/admin/billing" ? (
                  <span
                    key={n.to}
                    title={t("admin.lockedNav")}
                    aria-disabled
                    className="flex cursor-not-allowed items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-slate-400 select-none"
                  >
                    <n.icon className="size-[18px] text-slate-300" />
                    <span className="flex-1">{t(n.label)}</span>
                    <Lock className="size-3.5 text-slate-300" />
                  </span>
                ) : (
                <NavLink
                  key={n.to}
                  to={n.to}
                  end={n.end}
                  prefetch="intent"
                  className={({ isActive }) =>
                    cn(
                      "group relative flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition",
                      isActive ? "bg-primary/[0.08] text-primary" : "text-slate-600 hover:bg-slate-100 hover:text-fg",
                    )
                  }
                >
                  {({ isActive }) => (
                    <>
                      {isActive ? <span className="absolute inset-y-1.5 w-[3px] rounded-full bg-primary [inset-inline-start:-0.75rem]" /> : null}
                      <n.icon className={cn("size-[18px]", isActive ? "text-primary" : "text-slate-400 group-hover:text-slate-600")} />
                      <span className="flex-1">{t(n.label)}</span>
                      {n.to === "/admin/orders" && notifications.newOrders > 0 ? (
                        <span className="min-w-5 rounded-full bg-primary px-1.5 text-center text-[11px] leading-5 font-bold text-white tabular">{notifications.newOrders}</span>
                      ) : null}
                    </>
                  )}
                </NavLink>
                ),
              )}
            </div>
          );
        })}
      </div>
      {notifications.platform.managed ? (
        <Link
          to="/admin/billing"
          className={cn(
            "mx-3 mb-3 rounded-xl border p-3 transition hover:shadow-sm",
            notifications.platform.locked ? "border-red-200 bg-red-50" : days != null && days <= 7 ? "border-amber-200 bg-amber-50" : "border-primary/15 bg-primary/[0.04]",
          )}
        >
          <div className="flex items-center gap-2">
            <img src="/brand/tadjer-mark.svg" alt="" className="size-5" />
            <span className="text-xs font-semibold">{t("admin.nav.billing")}</span>
          </div>
          <p className={cn("mt-1 text-sm font-bold", notifications.platform.locked ? "text-red-700" : "text-fg")}>
            {notifications.platform.locked
              ? t("admin.header.expired")
              : days != null
                ? t("admin.header.daysLeft", { count: Math.max(0, days) })
                : t(`admin.billing.status.${notifications.platform.status as "active"}`)}
          </p>
        </Link>
      ) : null}
    </nav>
  );
}

function Header({ onMenu, notifications }: { onMenu: () => void; notifications: AdminNotifications }) {
  const { admin, t, storeName } = useAdmin();
  const navigate = useNavigate();
  const location = useLocation();
  const [q, setQ] = useState("");

  return (
    <header className="sticky top-0 z-40 flex h-16 items-center gap-2 border-b border-line bg-surface/85 px-3 backdrop-blur-md md:px-6">
      <button onClick={onMenu} className="grid size-9 place-items-center rounded-lg text-slate-600 hover:bg-slate-100 lg:hidden" aria-label="menu">
        <Menu className="size-5" />
      </button>
      <Link to="/admin" className="lg:hidden">
        <img src="/brand/tadjer-mark.svg" alt="Tadjer" className="size-7" />
      </Link>

      <form
        className={cn("relative ms-1 hidden max-w-sm flex-1", !notifications.platform.locked && "sm:block")}
        onSubmit={(e) => {
          e.preventDefault();
          if (q.trim()) navigate(`/admin/orders?q=${encodeURIComponent(q.trim())}`);
        }}
      >
        <Search className="pointer-events-none absolute top-1/2 size-4 -translate-y-1/2 text-slate-400 [inset-inline-start:0.75rem]" />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t("admin.header.search")}
          className="h-9 w-full rounded-lg border border-transparent bg-slate-100 ps-9 pe-3 text-sm transition outline-none placeholder:text-slate-400 focus:border-primary/40 focus:bg-surface focus:ring-3 focus:ring-primary/10"
        />
      </form>

      <div className="ms-auto flex items-center gap-1">
        <a
          href="/"
          target="_blank"
          rel="noreferrer"
          className="hidden h-9 items-center gap-2 rounded-lg px-3 text-sm font-medium text-slate-600 hover:bg-slate-100 md:inline-flex"
          title={t("admin.viewStore")}
        >
          <ExternalLink className="size-4" />
          <span className="max-w-40 truncate">{storeName}</span>
        </a>

        <Dropdown
          label={t("admin.header.language")}
          width="w-44"
          trigger={() => (
            <span className="flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-sm font-medium text-slate-600 hover:bg-slate-100">
              <Globe className="size-4" />
              <span className="hidden sm:inline">{LOCALE_LABELS[admin.locale]}</span>
            </span>
          )}
        >
          {() => (
            <Form method="post" action="/admin/team" className="p-1">
              <input type="hidden" name="intent" value="my-locale" />
              <input type="hidden" name="redirectTo" value={location.pathname + location.search} />
              {LOCALES.map((l) => (
                <button key={l} name="locale" value={l} className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-sm hover:bg-slate-100">
                  {LOCALE_LABELS[l]}
                  {admin.locale === l ? <Check className="size-4 text-primary" /> : null}
                </button>
              ))}
            </Form>
          )}
        </Dropdown>

        <NotificationBell notifications={notifications} />

        <Dropdown
          label={t("admin.header.account")}
          trigger={(open) => (
            <span className={cn("flex h-9 items-center gap-2 rounded-lg ps-1 pe-2 hover:bg-slate-100", open && "bg-slate-100")}>
              <span className="grid size-7 place-items-center rounded-full bg-primary text-xs font-bold text-white">{initials(admin.name)}</span>
              <ChevronDown className="hidden size-3.5 text-slate-400 sm:block" />
            </span>
          )}
        >
          {(close) => (
            <div>
              <div className="border-b border-line px-4 py-3">
                <p className="truncate text-sm font-semibold">{admin.name}</p>
                <p className="truncate text-xs text-muted">{admin.email}</p>
              </div>
              <div className="p-1">
                <Link to="/admin/team" onClick={close} className="flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm hover:bg-slate-100">
                  <UserRound className="size-4 text-slate-400" /> {t("admin.team.myAccount")}
                </Link>
                <Link to="/admin/billing" onClick={close} className="flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm hover:bg-slate-100">
                  <CreditCard className="size-4 text-slate-400" /> {t("admin.nav.billing")}
                </Link>
                <a href="/" target="_blank" rel="noreferrer" className="flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm hover:bg-slate-100">
                  <ExternalLink className="size-4 text-slate-400" /> {t("admin.viewStore")}
                </a>
              </div>
              <Form method="post" action="/admin/logout" className="border-t border-line p-1">
                <button className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-red-600 hover:bg-red-50">
                  <LogOut className="size-4 rtl:rotate-180" /> {t("admin.logout")}
                </button>
              </Form>
            </div>
          )}
        </Dropdown>
      </div>
    </header>
  );
}

const SEEN_KEY = "tadjer_notifications_seen";

function NotificationBell({ notifications }: { notifications: AdminNotifications }) {
  const { t, money, date } = useAdmin();
  const [seen, setSeen] = useState(0);
  useEffect(() => {
    try {
      setSeen(Number(localStorage.getItem(SEEN_KEY)) || 0);
    } catch {
      /* storage unavailable */
    }
  }, []);
  const unread = notifications.recent.filter((o) => o.created_at > seen).length;
  const platformWarn = notifications.platform.managed && (notifications.platform.locked || (notifications.platform.daysLeft != null && notifications.platform.daysLeft <= 7));
  const badge = unread + (platformWarn ? 1 : 0);

  useEffect(() => {
    const base = document.title.replace(/^\(\d+\)\s*/, "");
    document.title = unread > 0 ? `(${unread}) ${base}` : base;
  }, [unread]);

  const markSeen = () => {
    const latest = Math.max(Date.now(), ...notifications.recent.map((o) => o.created_at));
    setSeen(latest);
    try {
      localStorage.setItem(SEEN_KEY, String(latest));
    } catch {
      /* storage unavailable */
    }
  };

  return (
    <Dropdown
      label={t("admin.header.notifications")}
      width="w-80"
      trigger={(open) => (
        <span className={cn("relative grid size-9 place-items-center rounded-lg text-slate-600 hover:bg-slate-100", open && "bg-slate-100")}>
          <Bell className="size-[18px]" />
          {badge > 0 ? (
            <span className="absolute top-1 grid h-4 min-w-4 place-items-center rounded-full bg-red-500 px-1 text-[10px] font-bold text-white ring-2 ring-surface [inset-inline-end:4px]">
              {badge > 9 ? "9+" : badge}
            </span>
          ) : null}
        </span>
      )}
    >
      {(close) => (
        <div>
          <div className="flex items-center justify-between border-b border-line px-4 py-3">
            <p className="text-sm font-semibold">{t("admin.header.notifications")}</p>
            {unread > 0 ? (
              <button onClick={markSeen} className="text-xs font-semibold text-primary hover:underline">
                {t("admin.header.markRead")}
              </button>
            ) : null}
          </div>
          <div className="max-h-96 overflow-y-auto">
            {platformWarn ? (
              <Link to="/admin/billing" onClick={close} className="flex gap-3 border-b border-line bg-amber-50/60 px-4 py-3 text-sm hover:bg-amber-50">
                <CreditCard className="mt-0.5 size-4 shrink-0 text-amber-600" />
                <span>
                  {notifications.platform.locked
                    ? t("admin.header.expired")
                    : t("admin.header.subscriptionEnds", { count: Math.max(0, notifications.platform.daysLeft ?? 0) })}
                </span>
              </Link>
            ) : null}
            {notifications.lowStock > 0 ? (
              <Link to="/admin/products?status=low" onClick={close} className="flex gap-3 border-b border-line px-4 py-3 text-sm hover:bg-slate-50">
                <PackageX className="mt-0.5 size-4 shrink-0 text-orange-500" />
                <span>{t("admin.header.lowStock", { count: notifications.lowStock })}</span>
              </Link>
            ) : null}
            {notifications.recent.map((o) => (
              <Link
                key={o.id}
                to={`/admin/orders/${o.id}`}
                onClick={close}
                className={cn("flex gap-3 border-b border-line px-4 py-3 text-sm last:border-0 hover:bg-slate-50", o.created_at > seen && "bg-primary/[0.03]")}
              >
                <span className={cn("mt-1.5 size-2 shrink-0 rounded-full", o.created_at > seen ? "bg-primary" : "bg-transparent")} />
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">
                    {t("admin.header.newOrder", { number: o.number })} · <span className="tabular">{money(o.total)}</span>
                  </span>
                  <span className="block truncate text-xs text-muted">
                    {o.customer_name}
                    {o.page_title ? ` · ${o.page_title}` : ""} · {date(o.created_at)}
                  </span>
                </span>
              </Link>
            ))}
            {!notifications.recent.length && !platformWarn && !notifications.lowStock ? (
              <p className="px-4 py-8 text-center text-sm text-muted">{t("admin.header.noNotifications")}</p>
            ) : null}
          </div>
          <Link to="/admin/orders?status=new" onClick={close} className="block border-t border-line px-4 py-2.5 text-center text-sm font-semibold text-primary hover:bg-slate-50">
            {t("admin.header.viewAll")}
          </Link>
        </div>
      )}
    </Dropdown>
  );
}

function initials(name: string) {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0])
      .join("")
      .toUpperCase() || "?"
  );
}

/** Errors inside the admin keep the admin look (and the sidebar when we're signed in). */
export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  const data = useRouteLoaderData("routes/admin/layout") as AdminData | undefined;
  const i18n = makeI18n(data?.admin.locale ?? "ar");
  const notFound = isRouteErrorResponse(error) && error.status === 404;
  if (!notFound) console.error(error);
  const body = (
    <div className="grid min-h-[60vh] place-items-center">
      <div className="card w-full max-w-md p-8 text-center">
        <span className="mx-auto grid size-12 place-items-center rounded-full bg-primary/10 text-primary">
          <AlertTriangle className="size-6" />
        </span>
        <h1 className="mt-4 text-lg font-bold">{notFound ? i18n.t("admin.error.notFound") : i18n.t("admin.error.title")}</h1>
        {import.meta.env.DEV && error instanceof Error ? (
          <pre className="mt-4 max-h-48 overflow-auto rounded-lg bg-slate-50 p-3 text-start text-xs text-slate-600" dir="ltr">
            {error.message}
          </pre>
        ) : null}
        <div className="mt-6 flex justify-center gap-2">
          <a href="/admin" className="inline-flex h-10 items-center rounded-lg bg-primary px-4 text-sm font-semibold text-on-primary">
            {i18n.t("admin.error.back")}
          </a>
          {!notFound ? (
            <button onClick={() => location.reload()} className="inline-flex h-10 items-center rounded-lg border border-line bg-surface px-4 text-sm font-semibold">
              {i18n.t("admin.error.retry")}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
  return (
    <I18nContext.Provider value={i18n}>
      <link rel="stylesheet" href={fontHref("IBM Plex Sans Arabic")} precedence="default" />
      <link rel="icon" href="/brand/tadjer-mark.svg" type="image/svg+xml" />
      <div className="admin-theme min-h-dvh bg-bg text-fg">
        {data ? (
          <Shell>{body}</Shell>
        ) : (
          <div className="p-6">
            <img src="/brand/tadjer-wordmark.svg" alt="Tadjer" className="mx-auto h-8 w-auto" />
            {body}
          </div>
        )}
      </div>
    </I18nContext.Provider>
  );
}
