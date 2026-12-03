import { Plug, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Badge, Button, Card, CardHeader, Field, IconButton, Input, Modal, Select, toast } from "~/components/ui";
import { PageHeader, th, td } from "~/components/admin/kit";
import { Copyable } from "~/components/admin/courier-panel";
import { readJson, useAdmin, useJsonAction, type ActionResult } from "~/lib/admin";
import { requireAdmin } from "~/lib/server/auth.server";
import { all, envOf } from "~/lib/server/db.server";
import { createToken, listTokens, revokeToken } from "~/lib/server/mcp/tokens.server";
import type { Route } from "./+types/api";

const EXPIRY_DAYS = [30, 90, 365] as const;

export async function loader({ request, context }: Route.LoaderArgs) {
  const env = envOf(context);
  await requireAdmin(env, request, "owner");
  const [tokens, members] = await Promise.all([
    listTokens(env),
    all<{ id: string; name: string; email: string }>(env.DB, "SELECT id, name, email FROM admins WHERE is_active = 1 ORDER BY created_at"),
  ]);
  return { tokens, members, mcpUrl: new URL("/mcp", request.url).href };
}

export async function action({ request, context }: Route.ActionArgs): Promise<(ActionResult & { token?: string }) | Response> {
  const env = envOf(context);
  const me = await requireAdmin(env, request, "owner");
  const b = await readJson<{ name?: string; admin?: string; expires?: string | number; id?: string }>(request);

  switch (b.intent) {
    case "create": {
      const name = (b.name ?? "").trim();
      if (!name) return { ok: false, error: "mcp_name_required" };
      if (name.length > 80) return { ok: false, error: "mcp_name_too_long" };
      const adminId = b.admin || me.id;
      const member = await env.DB.prepare("SELECT id FROM admins WHERE id = ? AND is_active = 1").bind(adminId).first<{ id: string }>();
      if (!member) return { ok: false, error: "mcp_member_invalid" };
      const days = b.expires === undefined || b.expires === "never" ? null : Number(b.expires);
      if (days !== null && !(EXPIRY_DAYS as readonly number[]).includes(days)) return { ok: false, error: "mcp_expiry_invalid" };
      const created = await createToken(env, adminId, name, days);
      return { ok: true, id: created.id, token: created.token };
    }
    case "revoke": {
      if (!b.id) return { ok: false, error: "not_found" };
      const done = await revokeToken(env, b.id);
      return done ? { ok: true } : { ok: false, error: "not_found" };
    }
  }
  return { ok: false, error: "unknown_intent" };
}

export default function ApiPage({ loaderData }: Route.ComponentProps) {
  const { t, date, admin } = useAdmin();
  const { tokens, members, mcpUrl } = loaderData;
  const [creating, setCreating] = useState<{ name: string; admin: string; expires: string } | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  const act = useJsonAction({
    onSuccess: (d) => {
      const token = (d as { token?: string }).token;
      if (token) setShown(token);
      setCreating(null);
    },
  });

  const copy = (text: string) =>
    navigator.clipboard
      .writeText(text)
      .then(() => toast.success(t("mcp.tokenCopied")))
      .catch(() => toast.error(t("admin.error")));

  const claudeCode = `claude mcp add --transport http kelle-store ${mcpUrl} --header "Authorization: Bearer <token>"`;
  const json = JSON.stringify({ mcpServers: { "kelle-store": { type: "http", url: mcpUrl, headers: { Authorization: "Bearer <token>" } } } }, null, 2);

  return (
    <>
      <PageHeader title={t("admin.nav.api")} description={t("mcp.intro")} />
      <div className="grid min-w-0 gap-5">
        <Card className="min-w-0">
          <CardHeader title={t("mcp.connect")} description={t("mcp.connectHint")} />
          <div className="grid min-w-0 gap-5 p-5">
            <div className="grid min-w-0 gap-1.5">
              <p className="text-sm font-medium">{t("mcp.serverUrl")}</p>
              <div>
                <Copyable value={mcpUrl} />
              </div>
            </div>
            <div className="grid min-w-0 gap-1.5">
              <p className="text-sm font-medium">{t("mcp.claudeCode")}</p>
              <CodeBlock code={claudeCode} onCopy={() => copy(claudeCode)} />
            </div>
            <div className="grid min-w-0 gap-1.5">
              <p className="text-sm font-medium">{t("mcp.jsonConfig")}</p>
              <CodeBlock code={json} onCopy={() => copy(json)} />
            </div>
          </div>
        </Card>

        <Card className="min-w-0">
          <CardHeader
            title={t("mcp.tokens")}
            description={t("mcp.tokensHint")}
            actions={
              <Button size="sm" onClick={() => setCreating({ name: "", admin: admin.id, expires: "never" })}>
                <Plus className="size-4" /> {t("mcp.create")}
              </Button>
            }
          />
          <p className="px-5 pt-3 text-xs text-muted">{t("mcp.permissionsNote")}</p>
          {tokens.length === 0 ? (
            <div className="flex items-center gap-2 p-5 text-sm text-muted">
              <Plug className="size-4" /> {t("mcp.noTokens")}
            </div>
          ) : (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b border-line bg-bg/60">
                  <tr>
                    <th className={th}>{t("mcp.col.name")}</th>
                    <th className={th}>{t("mcp.col.member")}</th>
                    <th className={th}>{t("mcp.col.lastUsed")}</th>
                    <th className={th}>{t("mcp.col.expires")}</th>
                    <th className="w-12" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {tokens.map((tok) => {
                    const expired = tok.expires_at != null && tok.expires_at <= Date.now();
                    return (
                      <tr key={tok.id} className={expired || !tok.admin_active ? "opacity-60" : ""}>
                        <td className={td}>
                          <p className="font-semibold">{tok.name}</p>
                          <p dir="ltr" className="font-mono text-xs text-muted">
                            {tok.prefix}…
                          </p>
                        </td>
                        <td className={td}>
                          <p>{tok.admin_name}</p>
                          <p className="text-xs text-muted" dir="ltr">
                            {tok.admin_email}
                          </p>
                          {!tok.admin_active ? <Badge tone="red">{t("mcp.memberDisabled")}</Badge> : null}
                        </td>
                        <td className={`${td} text-xs text-muted whitespace-nowrap`}>{tok.last_used_at ? date(tok.last_used_at) : t("mcp.neverUsed")}</td>
                        <td className={`${td} text-xs whitespace-nowrap`}>
                          {expired ? (
                            <Badge tone="red">{t("mcp.expired")}</Badge>
                          ) : tok.expires_at ? (
                            <span className="text-muted">{date(tok.expires_at, false)}</span>
                          ) : (
                            <span className="text-muted">{t("mcp.expiry.never")}</span>
                          )}
                        </td>
                        <td className="px-2">
                          <IconButton
                            label={t("mcp.revoke")}
                            className="hover:text-red-600"
                            onClick={() => confirm(t("mcp.revokeConfirm")) && act.submit({ intent: "revoke", id: tok.id })}
                          >
                            <Trash2 className="size-4" />
                          </IconButton>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>

      <Modal
        open={!!creating}
        onClose={() => setCreating(null)}
        title={t("mcp.createTitle")}
        size="sm"
        footer={
          <Button loading={act.busy} onClick={() => creating && act.submit({ intent: "create", ...creating })}>
            {t("admin.create")}
          </Button>
        }
      >
        {creating ? (
          <div className="grid gap-4">
            <Field label={t("mcp.tokenName")}>
              <Input maxLength={80} value={creating.name} placeholder={t("mcp.tokenNamePlaceholder")} onChange={(e) => setCreating({ ...creating, name: e.target.value })} />
            </Field>
            <Field label={t("mcp.actsAs")}>
              <Select value={creating.admin} onChange={(e) => setCreating({ ...creating, admin: e.target.value })}>
                {members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} · {m.email}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={t("mcp.expiry")}>
              <Select value={creating.expires} onChange={(e) => setCreating({ ...creating, expires: e.target.value })}>
                <option value="never">{t("mcp.expiry.never")}</option>
                <option value="30">{t("mcp.expiry.d30")}</option>
                <option value="90">{t("mcp.expiry.d90")}</option>
                <option value="365">{t("mcp.expiry.d365")}</option>
              </Select>
            </Field>
          </div>
        ) : null}
      </Modal>

      <Modal open={!!shown} onClose={() => setShown(null)} title={t("mcp.createTitle")} size="sm" footer={<Button onClick={() => setShown(null)}>{t("mcp.done")}</Button>}>
        {shown ? (
          <div className="grid gap-4">
            <p className="text-sm text-muted">{t("mcp.shownOnce")}</p>
            <div className="flex items-stretch gap-2">
              <code dir="ltr" className="min-w-0 flex-1 rounded-lg bg-bg p-3 font-mono text-xs break-all text-start">
                {shown}
              </code>
              <Button variant="secondary" onClick={() => copy(shown)}>
                {t("admin.copy")}
              </Button>
            </div>
          </div>
        ) : null}
      </Modal>
    </>
  );
}

function CodeBlock({ code, onCopy }: { code: string; onCopy: () => void }) {
  const { t } = useAdmin();
  return (
    <div className="flex min-w-0 items-start gap-2">
      <pre dir="ltr" className="min-w-0 flex-1 overflow-x-auto rounded-lg bg-bg p-3 font-mono text-xs leading-relaxed text-start">
        {code}
      </pre>
      <Button size="sm" variant="secondary" className="shrink-0" onClick={onCopy}>
        {t("admin.copy")}
      </Button>
    </div>
  );
}
