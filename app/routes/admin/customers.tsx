import { Ban, Search, Users } from "lucide-react";
import { Form, Link, useNavigation, useSearchParams, useSubmit } from "react-router";
import { PageHeader, Pagination, TabStrip, td, th } from "~/components/admin/kit";
import { Badge, EmptyState, Input, Select } from "~/components/ui";
import { useAdmin } from "~/lib/admin";
import { requireAdmin } from "~/lib/server/auth.server";
import { envOf } from "~/lib/server/db.server";
import { listCustomers, type CustomerFilter, type CustomerSort } from "~/lib/server/customers.server";
import { cn } from "~/lib/utils";
import type { Route } from "./+types/customers";

const FILTERS: CustomerFilter[] = ["all", "repeat", "returned", "blocked"];
const SORTS: CustomerSort[] = ["last", "orders", "spent"];

export async function loader({ request, context }: Route.LoaderArgs) {
  const env = envOf(context);
  await requireAdmin(env, request, "orders.view_all");
  const url = new URL(request.url);
  const q = (url.searchParams.get("q") ?? "").trim().slice(0, 100);
  const filter = FILTERS.find((f) => f === url.searchParams.get("filter")) ?? "all";
  const sort = SORTS.find((s) => s === url.searchParams.get("sort")) ?? "last";
  const page = Math.max(1, Number.parseInt(url.searchParams.get("page") ?? "1", 10) || 1);
  const { rows, total, pages } = await listCustomers(env, { q, filter, sort, page });
  return { rows, total, pages, page: Math.min(page, pages), q, filter, sort };
}

export default function Customers({ loaderData }: Route.ComponentProps) {
  const { rows, total, pages, page, q, filter, sort } = loaderData;
  const { t, money, date } = useAdmin();
  const [params] = useSearchParams();
  const navigation = useNavigation();
  const submit = useSubmit();

  const tabLink = (f: CustomerFilter) => {
    const next = new URLSearchParams(params);
    if (f === "all") next.delete("filter");
    else next.set("filter", f);
    next.delete("page");
    return `?${next}`;
  };

  return (
    <>
      <PageHeader title={t("customers.title")} description={t("customers.count", { count: total })} />

      <TabStrip
        tabs={FILTERS.map((f) => ({
          key: f,
          to: tabLink(f),
          label: t(`customers.filter.${f}`),
          count: filter === f ? total : undefined,
          active: filter === f,
        }))}
      />

      <Form
        method="get"
        className="card mb-4 p-3"
        onChange={(e) => {
          const el = e.target as HTMLElement;
          if (el.tagName === "SELECT") submit(e.currentTarget, { replace: true });
        }}
      >
        {filter !== "all" ? <input type="hidden" name="filter" value={filter} /> : null}
        <div className="flex flex-wrap gap-2">
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute top-1/2 size-4 -translate-y-1/2 text-muted [inset-inline-start:0.75rem]" />
            <Input name="q" defaultValue={q} placeholder={t("customers.search")} className="ps-9" type="search" />
          </div>
          <Select name="sort" defaultValue={sort} className="w-auto" aria-label={t("customers.sort.last")}>
            {SORTS.map((s) => (
              <option key={s} value={s}>
                {t(`customers.sort.${s}`)}
              </option>
            ))}
          </Select>
        </div>
      </Form>

      <div className={cn("card overflow-hidden transition-opacity", navigation.state === "loading" && "opacity-60")}>
        {rows.length === 0 ? (
          <EmptyState icon={<Users />} title={t("customers.empty")} />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b border-line bg-bg/60">
                  <tr>
                    <th className={th}>{t("admin.customer")}</th>
                    <th className={th}>{t("customers.col.phone")}</th>
                    <th className={cn(th, "hidden md:table-cell")}>{t("order.region")}</th>
                    <th className={th}>{t("customers.col.orders")}</th>
                    <th className={th}>{t("customers.col.delivered")}</th>
                    <th className={th}>{t("customers.col.spent")}</th>
                    <th className={cn(th, "hidden sm:table-cell")}>{t("customers.col.last")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {rows.map((r) => {
                    const rate = r.delivered + r.returned > 0 ? Math.round((r.delivered / (r.delivered + r.returned)) * 100) : null;
                    return (
                      <tr key={r.phone_normalized} className="transition hover:bg-bg/60">
                        <td className={td}>
                          <div className="flex flex-wrap items-center gap-2">
                            <Link to={`/admin/customers/${encodeURIComponent(r.phone_normalized)}`} className="font-semibold hover:underline">
                              {r.name || "—"}
                            </Link>
                            {r.is_blocked ? (
                              <Badge tone="red">
                                <Ban className="size-3" /> {t("customers.blocked")}
                              </Badge>
                            ) : null}
                          </div>
                        </td>
                        <td className={cn(td, "tabular")}>
                          <span dir="ltr" className="text-muted">
                            {r.phone}
                          </span>
                        </td>
                        <td className={cn(td, "hidden md:table-cell text-muted")}>{r.region}</td>
                        <td className={cn(td, "tabular font-semibold")}>
                          {r.orders}
                          {r.open > 0 ? <span className="ms-1.5 text-xs font-normal text-muted">{t("customers.open", { count: r.open })}</span> : null}
                        </td>
                        <td className={cn(td, "tabular")}>
                          <span className="text-emerald-600">{r.delivered}</span>
                          <span className="text-muted"> / </span>
                          <span className="text-orange-600">{r.returned}</span>
                          {rate != null ? <span className="ms-1.5 text-xs text-muted">({rate}%)</span> : null}
                        </td>
                        <td className={cn(td, "tabular")}>{money(r.spent)}</td>
                        <td className={cn(td, "hidden text-muted sm:table-cell")}>{date(r.last_at, false)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <Pagination page={page} pages={pages} total={total} />
          </>
        )}
      </div>
    </>
  );
}
