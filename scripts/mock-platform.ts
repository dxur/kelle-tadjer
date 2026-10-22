/**
 * Local mock of the Tadjer platform API — for testing subscriptions without the real service.
 *
 *   bun scripts/mock-platform.ts
 *
 * Then in .dev.vars:
 *   PLATFORM_API_URL=http://127.0.0.1:8788
 *   PLATFORM_LICENSE_KEY=dev-license
 *   PLATFORM_WEBHOOK_SECRET=dev-webhook-secret
 *
 * Control it from your browser:
 *   http://127.0.0.1:8788/set?status=active&days=30      → active, 30 days left
 *   http://127.0.0.1:8788/set?status=active&days=3       → shows the "ends soon" warnings
 *   http://127.0.0.1:8788/set?status=expired             → store goes offline
 *   http://127.0.0.1:8788/set?status=suspended
 * Each /set also pushes a signed webhook to the store (STORE_URL, default http://127.0.0.1:5173).
 */
const PORT = 8788;
const LICENSE_KEY = process.env.PLATFORM_LICENSE_KEY ?? "dev-license";
const WEBHOOK_SECRET = process.env.PLATFORM_WEBHOOK_SECRET ?? "dev-webhook-secret";
const STORE_URL = process.env.STORE_URL ?? "http://127.0.0.1:5173";
const DAY = 86_400_000;

let license = {
  status: "active" as "active" | "trial" | "expired" | "suspended",
  plan: "Pro",
  expiresAt: new Date(Date.now() + 1 * DAY).toISOString(),
  graceDays: 0,
  message: null as string | null,
  payment: {
    amount: "3500 DA / month",
    instructions: "BaridiMob / CCP: 00799999 0000000000 00\nSend the receipt on WhatsApp with your store domain.",
    whatsapp: "213555000000",
    email: "billing@tadjer.dz",
  },
};

async function sign(body: string) {
  const ts = Math.floor(Date.now() / 1000).toString();
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(WEBHOOK_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${ts}.${body}`));
  return { ts, sig: [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("") };
}

async function pushWebhook() {
  const body = JSON.stringify({ event: "license.updated", license });
  const { ts, sig } = await sign(body);
  try {
    const res = await fetch(`${STORE_URL}/api/platform/webhook`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-tadjer-timestamp": ts, "x-tadjer-signature": sig },
      body,
    });
    return `${res.status} ${await res.text()}`;
  } catch (e) {
    return `webhook failed: ${(e as Error).message}`;
  }
}

Bun.serve({
  port: PORT,
  hostname: "127.0.0.1",
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/v1/license/check" && req.method === "POST") {
      if (req.headers.get("authorization") !== `Bearer ${LICENSE_KEY}`) return Response.json({ error: "invalid_license_key" }, { status: 401 });
      const body = await req.json().catch(() => ({}));
      console.log("check from", body);
      return Response.json({ license });
    }
    if (url.pathname === "/set") {
      const status = url.searchParams.get("status");
      if (status === "active" || status === "trial" || status === "expired" || status === "suspended") license.status = status;
      const days = url.searchParams.get("days");
      if (days != null) license.expiresAt = new Date(Date.now() + Number(days) * DAY).toISOString();
      license.message = url.searchParams.get("message");
      const webhook = await pushWebhook();
      return Response.json({ license, webhook });
    }
    return Response.json({ license, usage: "/set?status=active|trial|expired|suspended&days=N" });
  },
});
console.log(`Mock Tadjer platform API on http://127.0.0.1:${PORT}  (store: ${STORE_URL})`);
