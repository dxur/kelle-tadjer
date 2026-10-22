import { type RouteConfig, index, layout, prefix, route } from "@react-router/dev/routes";

export default [
  // ── resource routes
  route("api/upload", "routes/api/upload.ts"),
  route("api/track", "routes/api/track.ts"),
  route("api/platform/webhook", "routes/api/platform-webhook.ts"),
  route("robots.txt", "routes/api/robots.ts"),
  route("sitemap.xml", "routes/api/sitemap.ts"),

  // ── admin
  route("admin/login", "routes/admin/login.tsx"),
  route("admin/setup", "routes/admin/setup.tsx"),
  route("admin/logout", "routes/admin/logout.ts"),
  route("admin/orders/export", "routes/admin/orders-export.ts"),
  route("admin/preview/:id", "routes/admin/page-preview.tsx"),
  route("admin/notifications", "routes/admin/notifications.ts"),
  layout("routes/admin/layout.tsx", [
    route("admin", "routes/admin/dashboard.tsx"),
    route("admin/orders", "routes/admin/orders.tsx"),
    route("admin/orders/:id", "routes/admin/order.tsx"),
    route("admin/products", "routes/admin/products.tsx"),
    route("admin/products/:id", "routes/admin/product.tsx"),
    route("admin/categories", "routes/admin/categories.tsx"),
    route("admin/shipping", "routes/admin/shipping.tsx"),
    route("admin/pages", "routes/admin/pages.tsx"),
    route("admin/pages/:id", "routes/admin/page-editor.tsx"),
    route("admin/marketing", "routes/admin/marketing.tsx"),
    route("admin/settings", "routes/admin/settings.tsx"),
    route("admin/team", "routes/admin/team.tsx"),
    route("admin/billing", "routes/admin/billing.tsx"),
    route("admin/*", "routes/admin/not-found.tsx"),
  ]),

  // ── standalone landing pages (brand-independent)
  route("p/:slug", "routes/landing/page.tsx"),
  route("p/:slug/thanks", "routes/landing/thanks.tsx"),

  // ── storefront, with optional language prefix: /, /fr, /en/product/x …
  ...prefix(":lang?", [
    layout("routes/store/layout.tsx", [
      index("routes/store/home.tsx"),
      route("product/:slug", "routes/store/product.tsx"),
      route("category/:slug", "routes/store/category.tsx"),
      route("cart", "routes/store/cart.tsx"),
      route("checkout", "routes/store/checkout.tsx"),
      route("order/:id", "routes/store/order.tsx"),
    ]),
  ]),
] satisfies RouteConfig;
