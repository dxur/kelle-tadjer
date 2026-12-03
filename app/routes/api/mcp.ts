/**
 * MCP server over Streamable HTTP, stateless: one JSON-RPC message (or batch) per POST, answered
 * with application/json. No sessions, no SSE stream. Auth is a personal API token
 * (`Authorization: Bearer kst_…`), not the admin cookie, so the session guard and the Origin check
 * do not apply here. The subscription lock does.
 */
import { clientIp, recordFailure, underLimit } from "~/lib/server/auth.server";
import { envOf } from "~/lib/server/db.server";
import { getPlatformState, isLocked } from "~/lib/server/platform.server";
import { getSettings } from "~/lib/server/settings.server";
import { authenticate } from "~/lib/server/mcp/tokens.server";
import { findTool, toolsFor, ToolError, type ToolContext } from "~/lib/server/mcp/tools.server";
import type { Route } from "./+types/mcp";

const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const LATEST_VERSION = "2025-06-18";
const MAX_BODY_CHARS = 1_000_000;
/** Failed token checks per IP: 10 per 15 minutes. */
const AUTH_LIMIT = 10;
const AUTH_WINDOW_S = 15 * 60;

const INSTRUCTIONS =
  "This is the back office of an online store that sells with cash on delivery in Algeria. Orders go " +
  "new → confirmed (or cancelled) → shipped → delivered or returned (these are the lifecycle stages); each order also has a team-configurable status inside its stage (e.g. no_answer, or custom ones such as \"call back later\"); returned and cancelled " +
  "orders go back to stock. Money in every tool input and output is in DZD major units: 3900 means " +
  "3,900 DZD. Order numbers (e.g. 1042) and order ids both work. Landing pages live at /p/<slug>: new " +
  "pages and products start as drafts (not public); publish a page with update_page status \"published\" " +
  "and a product with save_product active true, only when the user asks. Edit page content with get_page then " +
  "edit_page_blocks. Only the tools this token may use are " +
  "listed; each call is checked against the permissions of the team member the token belongs to.";

class RpcError extends Error {
  constructor(
    public code: number,
    message: string,
  ) {
    super(message);
  }
}

type Id = string | number | null;

const rpcError = (id: Id, code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });

function json(body: unknown, init: ResponseInit = {}) {
  return new Response(JSON.stringify(body), {
    ...init,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...(init.headers as Record<string, string> | undefined) },
  });
}

export function loader() {
  return json(rpcError(null, -32600, "Send a JSON-RPC message with POST"), { status: 405, headers: { Allow: "POST" } });
}

export async function action({ request, context }: Route.ActionArgs) {
  if (request.method !== "POST") {
    return json(rpcError(null, -32600, "Send a JSON-RPC message with POST"), { status: 405, headers: { Allow: "POST" } });
  }
  const env = envOf(context);

  // Failed token checks are counted per IP. Once over the limit, the request is refused before the token is looked at.
  const rateKey = `mcp:ip:${clientIp(request) || "unknown"}`;
  if (!(await underLimit(env, rateKey, AUTH_LIMIT))) {
    return json(rpcError(null, -32000, "Too many failed attempts. Try again in 15 minutes."), {
      status: 429,
      headers: { "Retry-After": String(AUTH_WINDOW_S) },
    });
  }
  const admin = await authenticate(env, request);
  if (!admin) {
    await recordFailure(env, rateKey, AUTH_WINDOW_S);
    return json(rpcError(null, -32001, "Unauthorized: send a valid API token as 'Authorization: Bearer <token>'."), {
      status: 401,
      headers: { "WWW-Authenticate": "Bearer" },
    });
  }

  if (isLocked(await getPlatformState(env))) {
    return json(rpcError(null, -32003, "The store subscription is inactive. Renew it in the admin billing page."), { status: 403 });
  }

  const text = await request.text();
  if (text.length > MAX_BODY_CHARS) return json(rpcError(null, -32600, "Request too large"), { status: 413 });

  let message: unknown;
  try {
    message = JSON.parse(text);
  } catch {
    return json(rpcError(null, -32700, "Parse error"), { status: 400 });
  }

  const batch = Array.isArray(message);
  const items = batch ? (message as unknown[]) : [message];
  if (batch && items.length === 0) return json(rpcError(null, -32600, "Invalid Request: empty batch"), { status: 400 });

  const ctx: ToolContext = { env, admin, settings: await getSettings(env) };
  const responses: object[] = [];
  for (const item of items) {
    const r = await handleMessage(item, ctx);
    if (r) responses.push(r);
  }
  // Only notifications (or client responses) in the POST: nothing to say.
  if (!responses.length) return new Response(null, { status: 202, headers: { "cache-control": "no-store" } });
  return json(batch ? responses : responses[0]);
}

/** One JSON-RPC message. Returns the response, or null for notifications and client responses. */
async function handleMessage(item: unknown, ctx: ToolContext): Promise<object | null> {
  if (!item || typeof item !== "object" || Array.isArray(item)) return rpcError(null, -32600, "Invalid Request");
  const m = item as { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown; result?: unknown; error?: unknown };
  const id: Id = typeof m.id === "string" || typeof m.id === "number" || m.id === null ? m.id : null;

  if (typeof m.method !== "string") {
    // A response to a request we never send: nothing to do.
    if ("result" in m || "error" in m) return null;
    return rpcError(id, -32600, "Invalid Request");
  }
  // Notifications carry no id and get no reply (this includes every notifications/* message).
  if (!("id" in m)) return null;

  try {
    const result = await dispatch(m.method, m.params, ctx);
    return { jsonrpc: "2.0", id, result };
  } catch (e) {
    if (e instanceof RpcError) return rpcError(id, e.code, e.message);
    console.error("mcp: unexpected error in", m.method, e);
    return rpcError(id, -32603, "Internal error");
  }
}

async function dispatch(method: string, params: unknown, ctx: ToolContext): Promise<unknown> {
  switch (method) {
    case "initialize": {
      const asked = (params as { protocolVersion?: unknown } | undefined)?.protocolVersion;
      const version = typeof asked === "string" && PROTOCOL_VERSIONS.includes(asked) ? asked : LATEST_VERSION;
      return {
        protocolVersion: version,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "kelle-store", version: "1.0.0" },
        instructions: INSTRUCTIONS,
      };
    }
    case "ping":
      return {};
    case "tools/list":
      return {
        tools: toolsFor(ctx.admin).map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
          ...(t.annotations ? { annotations: t.annotations } : {}),
        })),
      };
    case "tools/call":
      return callTool(params, ctx);
    default:
      throw new RpcError(-32601, `Method not found: ${method}`);
  }
}

async function callTool(params: unknown, ctx: ToolContext) {
  const p = params as { name?: unknown; arguments?: unknown } | undefined;
  if (!p || typeof p !== "object" || typeof p.name !== "string") throw new RpcError(-32602, "tools/call needs a tool name");
  const args = p.arguments ?? {};
  if (typeof args !== "object" || args === null || Array.isArray(args)) throw new RpcError(-32602, "arguments must be an object");

  // Tools this admin may not use look exactly like unknown tools.
  const tool = findTool(p.name, ctx.admin);
  if (!tool) throw new RpcError(-32602, `Unknown tool: ${p.name}`);

  try {
    const result = await tool.run(ctx, args as Record<string, unknown>);
    return {
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      structuredContent: result,
    };
  } catch (e) {
    if (e instanceof ToolError) return { content: [{ type: "text", text: e.message }], isError: true };
    // Logged by tool name only: arguments can hold customer data.
    console.error("mcp: tool failed", tool.name, e);
    return { content: [{ type: "text", text: "Internal error while running the tool." }], isError: true };
  }
}
