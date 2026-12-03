import { Ban, ExternalLink } from "lucide-react";
import { Link } from "react-router";
import { Badge } from "~/components/ui";
import { useAdmin } from "~/lib/admin";
import type { CustomerSummary as Summary } from "~/lib/server/customers.server";

/** One-line customer history for the order screen: orders, delivery record, note, blocked flag. */
export function CustomerSummary({ summary, phone }: { summary: Summary; phone: string }) {
  const { t } = useAdmin();
  const rate = summary.deliveryRate == null ? null : Math.round(summary.deliveryRate * 100);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm">
      {summary.orders === 0 ? (
        <span className="text-muted">{t("customers.noHistory")}</span>
      ) : (
        <span className="tabular">
          {rate == null
            ? t("customers.summaryNoRate", { orders: summary.orders, delivered: summary.delivered, returned: summary.returned })
            : t("customers.summary", { orders: summary.orders, delivered: summary.delivered, returned: summary.returned, rate })}
        </span>
      )}
      {summary.note ? (
        <span className="max-w-full truncate text-muted" title={summary.note}>
          {summary.note}
        </span>
      ) : null}
      {summary.is_blocked ? (
        <Badge tone="red">
          <Ban className="size-3" /> {t("customers.blocked")}
        </Badge>
      ) : null}
      <Link to={`/admin/customers/${encodeURIComponent(phone)}`} className="inline-flex items-center gap-1 font-semibold text-[var(--accent)] hover:underline">
        {t("customers.viewCustomer")} <ExternalLink className="size-3 rtl:rotate-180" />
      </Link>
    </div>
  );
}
