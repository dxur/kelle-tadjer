/**
 * Manual check of the MCP endpoint: initialize → tools/list → tools/call list_orders.
 *   URL=http://localhost:5173/mcp TOKEN=kst_… bun scripts/mcp-smoke.ts
 * The token is only sent in the Authorization header and never printed.
 */
const url = process.env.URL;
const token = process.env.TOKEN;
if (!url || !token) {
  console.error("Set URL (the /mcp endpoint) and TOKEN (a kst_ token from /admin/api).");
  process.exit(1);
}

let nextId = 1;

async function rpc(method: string, params?: unknown) {
  const res = await fetch(url!, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`${method}: HTTP ${res.status} ${body}`);
  return JSON.parse(body);
}

async function notify(method: string) {
  const res = await fetch(url!, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", method }),
  });
  console.log(`${method}: HTTP ${res.status} (expected 202)`);
}

const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "mcp-smoke", version: "0" } });
console.log("initialize:", JSON.stringify(init.result ?? init.error, null, 2));
await notify("notifications/initialized");

const list = await rpc("tools/list");
if (list.error) throw new Error(JSON.stringify(list.error));
console.log(`tools/list: ${list.result.tools.length} tools`);
for (const t of list.result.tools) console.log(`  - ${t.name}`);

const call = await rpc("tools/call", { name: "list_orders", arguments: { limit: 5 } });
console.log("tools/call list_orders:");
console.log(call.result?.content?.[0]?.text ?? JSON.stringify(call, null, 2));
