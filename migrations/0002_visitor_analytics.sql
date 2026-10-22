-- Visitor analytics: unique visitors, funnel steps, traffic sources and devices.
--
-- daily_stats replaces daily_views. One row per (scope, day, metric, dim):
--   scope  : 'store' | 'page:<id>' | 'product:<id>'
--   metric : 'views'        page loads
--            'visitors'     unique browsers per day
--            'add_to_cart'  unique browsers per day that added to cart
--            'checkout'     unique browsers per day that started checkout / the order form
--            'source'       unique visitors by traffic source (dim = facebook, tiktok, direct, …)
--            'device'       unique visitors by device (dim = mobile | tablet | desktop)
CREATE TABLE daily_stats (
  scope   TEXT NOT NULL,
  day     TEXT NOT NULL,
  metric  TEXT NOT NULL,
  dim     TEXT NOT NULL DEFAULT '',
  value   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (scope, day, metric, dim)
);
CREATE INDEX idx_daily_stats_day ON daily_stats(day, metric);

INSERT INTO daily_stats (scope, day, metric, dim, value)
SELECT scope, day, 'views', '', views FROM daily_views;
DROP TABLE daily_views;

-- Where each order came from, classified the same way as visits.
ALTER TABLE orders ADD COLUMN traffic_source TEXT;
ALTER TABLE orders ADD COLUMN device TEXT;

UPDATE orders SET traffic_source = CASE
    WHEN utm_source IS NOT NULL AND utm_source != '' THEN lower(utm_source)
    WHEN referrer LIKE '%facebook.%' OR referrer LIKE '%fb.%' THEN 'facebook'
    WHEN referrer LIKE '%instagram.%' THEN 'instagram'
    WHEN referrer LIKE '%tiktok.%' THEN 'tiktok'
    WHEN referrer LIKE '%google.%' THEN 'google'
    WHEN referrer IS NOT NULL AND referrer != '' THEN 'other'
    ELSE 'direct'
  END,
  device = CASE
    WHEN user_agent LIKE '%iPad%' OR user_agent LIKE '%Tablet%' THEN 'tablet'
    WHEN user_agent LIKE '%Mobi%' OR user_agent LIKE '%iPhone%' OR user_agent LIKE '%Android%' THEN 'mobile'
    WHEN user_agent IS NOT NULL THEN 'desktop'
    ELSE NULL
  END;

CREATE INDEX idx_orders_source ON orders(traffic_source, created_at);
