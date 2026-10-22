import { all, first, type AppEnv } from "./db.server";
import { daysLeft, getPlatformState, isLocked, isManaged } from "./platform.server";

export type AdminNotifications = {
  newOrders: number;
  recent: Array<{ id: string; number: number; customer_name: string; total: number; created_at: number; page_title: string | null }>;
  lowStock: number;
  platform: { managed: boolean; status: string; daysLeft: number | null; locked: boolean };
};

/** Header bell + subscription pill data. Small, cheap queries; polled every minute by the admin header. */
export async function getNotifications(env: AppEnv): Promise<AdminNotifications> {
  const [count, recent, low, platform] = await Promise.all([
    first<{ n: number }>(env.DB, "SELECT COUNT(*) AS n FROM orders WHERE status = 'new'"),
    all<AdminNotifications["recent"][number]>(
      env.DB,
      `SELECT o.id, o.number, o.customer_name, o.total, o.created_at, p.title AS page_title
       FROM orders o LEFT JOIN pages p ON p.id = o.page_id WHERE o.status = 'new' ORDER BY o.created_at DESC LIMIT 8`,
    ),
    first<{ n: number }>(
      env.DB,
      `SELECT COUNT(*) AS n FROM products p WHERE p.is_active = 1 AND p.track_stock = 1
       AND COALESCE((SELECT SUM(stock) FROM product_variants v WHERE v.product_id = p.id AND v.is_active = 1), p.stock) <= 5`,
    ),
    getPlatformState(env),
  ]);
  return {
    newOrders: count?.n ?? 0,
    recent,
    lowStock: low?.n ?? 0,
    platform: { managed: isManaged(env), status: platform.status, daysLeft: daysLeft(platform), locked: isLocked(platform) },
  };
}
