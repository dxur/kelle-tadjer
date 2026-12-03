import { KeyRound, Plus, ShieldCheck, Trash2, UserX } from "lucide-react";
import { useState } from "react";
import { redirect } from "react-router";
import { PageHeader, td, th } from "~/components/admin/kit";
import { Badge, Button, Card, CardHeader, Field, IconButton, Input, Modal, Select } from "~/components/ui";
import { useAdmin, useJsonAction, type ActionResult } from "~/lib/admin";
import { isLocale, LOCALE_LABELS, LOCALES } from "~/lib/i18n";
import { createAdmin, hashPassword, passwordIterations, requireAdmin, verifyPassword, type AdminRole } from "~/lib/server/auth.server";
import { all, envOf, first } from "~/lib/server/db.server";
import { isPermission, PERMISSION_GROUPS, resolvePermissions, ROLE_PRESETS, type Permission, type RolePreset } from "~/lib/permissions";
import type { Route } from "./+types/team";

type Member = {
  id: string;
  email: string;
  name: string;
  role: AdminRole;
  job: string | null;
  permissions: Permission[];
  is_active: number;
  last_login_at: number | null;
  handled: number;
  confirmed: number;
  delivered: number;
  returned: number;
};

/** Validate a permission list from the client. */
const cleanPerms = (v: unknown): Permission[] => (Array.isArray(v) ? [...new Set(v.filter(isPermission))] : []);
const cleanJob = (v: unknown) => (typeof v === "string" && (v in ROLE_PRESETS || v === "custom") ? v : null);

export async function loader({ request, context }: Route.LoaderArgs) {
  const env = envOf(context);
  const me = await requireAdmin(env, request, undefined, { allowLocked: true });
  if (me.role !== "owner") return { team: [] as Member[] };
  // Performance over the last 30 days, by the agent the order is assigned to.
  const rows = await all<Omit<Member, "permissions"> & { permissions: string | null }>(
    env.DB,
    `SELECT a.id, a.email, a.name, a.role, a.job, a.permissions, a.is_active, a.last_login_at,
       COUNT(o.id) AS handled,
       COALESCE(SUM(o.status IN ('confirmed','shipped','delivered','returned')), 0) AS confirmed,
       COALESCE(SUM(o.status = 'delivered'), 0) AS delivered,
       COALESCE(SUM(o.status = 'returned'), 0) AS returned
     FROM admins a LEFT JOIN orders o ON o.assigned_to = a.id AND o.created_at >= ?
     GROUP BY a.id ORDER BY a.created_at`,
    Date.now() - 30 * 86_400_000,
  );
  return { team: rows.map((r) => ({ ...r, permissions: resolvePermissions(r.role, r.permissions) })) };
}

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult | Response> {
  const env = envOf(context);
  const me = await requireAdmin(env, request, undefined, { allowLocked: true });
  const db = env.DB;

  // Plain form post from the sidebar language switcher.
  if (!request.headers.get("content-type")?.includes("application/json")) {
    const form = await request.formData();
    const locale = String(form.get("locale"));
    if (form.get("intent") === "my-locale" && isLocale(locale)) {
      await db.prepare("UPDATE admins SET locale = ? WHERE id = ?").bind(locale, me.id).run();
    }
    const to = String(form.get("redirectTo") ?? "/admin");
    return redirect(to.startsWith("/admin") ? to : "/admin");
  }

  const b = (await request.json()) as Record<string, string>;
  if (b.intent === "my-profile") {
    await db.prepare("UPDATE admins SET name = ? WHERE id = ?").bind(String(b.name ?? "").trim() || me.name, me.id).run();
    if (b.newPassword) {
      if (b.newPassword.length < 10) return { ok: false, error: "password_too_short" };
      const row = await first<{ password_hash: string }>(db, "SELECT password_hash FROM admins WHERE id = ?", me.id);
      if (!row || !(await verifyPassword(String(b.currentPassword ?? ""), row.password_hash))) return { ok: false, error: "wrong_password" };
      await db.batch([
        db.prepare("UPDATE admins SET password_hash = ? WHERE id = ?").bind(await hashPassword(b.newPassword, passwordIterations(env)), me.id),
        // sign out other devices
        db.prepare("DELETE FROM sessions WHERE admin_id = ? AND created_at < ?").bind(me.id, Date.now() - 1000),
      ]);
    }
    return { ok: true };
  }

  if (me.role !== "owner") return { ok: false, error: "forbidden" };
  switch (b.intent) {
    case "create": {
      if (!b.email || !b.password || b.password.length < 10) return { ok: false, error: "password_too_short" };
      if (await first(db, "SELECT id FROM admins WHERE email = ?", b.email.trim().toLowerCase())) return { ok: false, error: "email_taken" };
      const role = b.role === "owner" ? "owner" : "staff";
      const id = await createAdmin(env, {
        email: b.email,
        name: b.name || b.email,
        password: b.password,
        role,
        locale: isLocale(b.locale) ? b.locale : me.locale,
      });
      if (role === "staff") {
        const raw = b as unknown as { permissions?: unknown; job?: unknown };
        await db
          .prepare("UPDATE admins SET permissions = ?, job = ? WHERE id = ?")
          .bind(JSON.stringify(cleanPerms(raw.permissions)), cleanJob(raw.job), id)
          .run();
      }
      return { ok: true };
    }
    case "access": {
      if (b.id === me.id) return { ok: false, error: "cannot_demote_self" };
      const raw = b as unknown as { permissions?: unknown; job?: unknown };
      const role = b.role === "owner" ? "owner" : "staff";
      await db.batch([
        db
          .prepare("UPDATE admins SET role = ?, permissions = ?, job = ? WHERE id = ?")
          .bind(role, role === "owner" ? null : JSON.stringify(cleanPerms(raw.permissions)), role === "owner" ? null : cleanJob(raw.job), b.id),
      ]);
      return { ok: true };
    }
    case "toggle":
      if (b.id === me.id) return { ok: false, error: "cannot_disable_self" };
      await db.batch([
        db.prepare("UPDATE admins SET is_active = 1 - is_active WHERE id = ?").bind(b.id),
        db.prepare("DELETE FROM sessions WHERE admin_id = ?").bind(b.id),
      ]);
      return { ok: true };
    case "reset":
      if (!b.password || b.password.length < 10) return { ok: false, error: "password_too_short" };
      await db.batch([
        db.prepare("UPDATE admins SET password_hash = ? WHERE id = ?").bind(await hashPassword(b.password, passwordIterations(env)), b.id),
        db.prepare("DELETE FROM sessions WHERE admin_id = ?").bind(b.id),
      ]);
      return { ok: true };
    case "delete":
      if (b.id === me.id) return { ok: false, error: "cannot_delete_self" };
      await db.prepare("DELETE FROM admins WHERE id = ?").bind(b.id).run();
      return { ok: true };
  }
  return { ok: false, error: "unknown_intent" };
}

export default function Team({ loaderData }: Route.ComponentProps) {
  const { t, admin, date } = useAdmin();
  const [profile, setProfile] = useState({ name: admin.name, currentPassword: "", newPassword: "" });
  const [creating, setCreating] = useState<{ email: string; name: string; password: string; role: AdminRole; locale: string; job: string; permissions: Permission[] } | null>(null);
  const [access, setAccess] = useState<{ id: string; name: string; role: AdminRole; job: string; permissions: Permission[] } | null>(null);
  const [resetting, setResetting] = useState<{ id: string; password: string } | null>(null);
  const me = useJsonAction({ onSuccess: () => setProfile((p) => ({ ...p, currentPassword: "", newPassword: "" })) });
  const act = useJsonAction({
    onSuccess: () => {
      setCreating(null);
      setResetting(null);
      setAccess(null);
    },
  });

  return (
    <>
      <PageHeader title={t("admin.nav.team")} />
      <div className="grid gap-5 lg:grid-cols-[380px_1fr]">
        <Card>
          <CardHeader title={t("admin.team.myAccount")} description={admin.email} />
          <form
            className="grid gap-4 p-5"
            onSubmit={(e) => {
              e.preventDefault();
              me.submit({ intent: "my-profile", ...profile });
            }}
          >
            <Field label={t("admin.name")}>
              <Input value={profile.name} onChange={(e) => setProfile({ ...profile, name: e.target.value })} />
            </Field>
            <Field label={t("admin.team.currentPassword")}>
              <Input type="password" dir="ltr" autoComplete="current-password" value={profile.currentPassword} onChange={(e) => setProfile({ ...profile, currentPassword: e.target.value })} />
            </Field>
            <Field label={t("admin.team.newPassword")} hint={t("admin.passwordHint")}>
              <Input type="password" dir="ltr" autoComplete="new-password" value={profile.newPassword} onChange={(e) => setProfile({ ...profile, newPassword: e.target.value })} />
            </Field>
            <Button type="submit" loading={me.busy}>
              {t("common.save")}
            </Button>
          </form>
        </Card>

        {admin.role === "owner" ? (
          <Card className="min-w-0">
            <CardHeader
              title={t("admin.team.members")}
              description={t("admin.team.rolesHint")}
              actions={
                <Button size="sm" onClick={() => setCreating({ email: "", name: "", password: "", role: "staff", locale: admin.locale, job: "confirmation", permissions: [...ROLE_PRESETS.confirmation] })}>
                  <Plus className="size-4" /> {t("admin.team.add")}
                </Button>
              }
            />
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b border-line bg-bg/60">
                  <tr>
                    <th className={th}>{t("admin.name")}</th>
                    <th className={th}>{t("admin.team.role")}</th>
                    <th className={th}>{t("admin.team.performance")}</th>
                    <th className={th}>{t("admin.team.lastLogin")}</th>
                    <th className="w-36" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {loaderData.team.map((m) => (
                    <tr key={m.id} className={m.is_active ? "" : "opacity-50"}>
                      <td className={td}>
                        <p className="font-semibold">{m.name}</p>
                        <p className="text-xs text-muted">{m.email}</p>
                      </td>
                      <td className={td}>
                        <Badge tone={m.role === "owner" ? "violet" : "gray"}>
                          {m.role === "owner" ? t("admin.role.owner") : m.job && m.job in ROLE_PRESETS ? t(`job.${m.job as RolePreset}`) : t("admin.role.staff")}
                        </Badge>
                        {!m.is_active ? <Badge tone="red" className="ms-1">{t("admin.team.disabled")}</Badge> : null}
                      </td>
                      <td className={`${td} text-xs whitespace-nowrap text-muted tabular`}>
                        {m.handled ? (
                          <>
                            <p className="font-medium text-fg">{t("admin.team.handled", { count: m.handled })}</p>
                            <p>
                              {t("admin.team.confirmRate", { rate: Math.round((m.confirmed / m.handled) * 100) })} ·{" "}
                              {t("admin.team.deliverRate", { rate: m.confirmed ? Math.round((m.delivered / m.confirmed) * 100) : 0 })}
                            </p>
                          </>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className={`${td} text-xs text-muted`}>{m.last_login_at ? date(m.last_login_at) : "—"}</td>
                      <td className="px-2">
                        {m.id !== admin.id ? (
                          <div className="flex justify-end">
                            <IconButton
                              label={t("admin.team.access")}
                              onClick={() => setAccess({ id: m.id, name: m.name, role: m.role, job: m.job ?? "custom", permissions: m.permissions })}
                            >
                              <ShieldCheck className="size-4" />
                            </IconButton>
                            <IconButton label={t("admin.team.resetPassword")} onClick={() => setResetting({ id: m.id, password: "" })}>
                              <KeyRound className="size-4" />
                            </IconButton>
                            <IconButton label={t("admin.team.toggle")} onClick={() => act.submit({ intent: "toggle", id: m.id })}>
                              <UserX className="size-4" />
                            </IconButton>
                            <IconButton label={t("common.delete")} className="hover:text-red-600" onClick={() => confirm(t("admin.confirmDelete")) && act.submit({ intent: "delete", id: m.id })}>
                              <Trash2 className="size-4" />
                            </IconButton>
                          </div>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        ) : null}
      </div>

      <Modal
        open={!!creating}
        onClose={() => setCreating(null)}
        title={t("admin.team.add")}
        footer={
          <Button loading={act.busy} onClick={() => creating && act.submit({ intent: "create", ...creating })}>
            {t("admin.create")}
          </Button>
        }
      >
        {creating ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t("admin.name")}>
              <Input value={creating.name} onChange={(e) => setCreating({ ...creating, name: e.target.value })} />
            </Field>
            <Field label={t("admin.email")}>
              <Input dir="ltr" type="email" value={creating.email} onChange={(e) => setCreating({ ...creating, email: e.target.value })} />
            </Field>
            <Field label={t("admin.password")} hint={t("admin.passwordHint")}>
              <Input dir="ltr" value={creating.password} onChange={(e) => setCreating({ ...creating, password: e.target.value })} />
            </Field>
            <AccessEditor value={creating} onChange={(v) => setCreating({ ...creating, ...v })} />
            <Field label={t("admin.language")}>
              <Select value={creating.locale} onChange={(e) => setCreating({ ...creating, locale: e.target.value })}>
                {LOCALES.map((l) => (
                  <option key={l} value={l}>
                    {LOCALE_LABELS[l]}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
        ) : null}
      </Modal>

      <Modal
        open={!!resetting}
        onClose={() => setResetting(null)}
        title={t("admin.team.resetPassword")}
        size="sm"
        footer={
          <Button loading={act.busy} onClick={() => resetting && act.submit({ intent: "reset", ...resetting })}>
            {t("common.save")}
          </Button>
        }
      >
        {resetting ? (
          <Field label={t("admin.team.newPassword")} hint={t("admin.passwordHint")}>
            <Input dir="ltr" value={resetting.password} onChange={(e) => setResetting({ ...resetting, password: e.target.value })} />
          </Field>
        ) : null}
      </Modal>

      <Modal
        open={!!access}
        onClose={() => setAccess(null)}
        title={access ? `${t("admin.team.access")} · ${access.name}` : ""}
        footer={
          <Button loading={act.busy} onClick={() => access && act.submit({ intent: "access", ...access })}>
            {t("common.save")}
          </Button>
        }
      >
        {access ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <AccessEditor value={access} onChange={(v) => setAccess({ ...access, ...v })} />
          </div>
        ) : null}
      </Modal>
    </>
  );
}

type Access = { role: AdminRole; job: string; permissions: Permission[] };

/** Role + preset + permission checkboxes. Picking a preset fills the boxes; editing a box makes it "custom". */
function AccessEditor({ value, onChange }: { value: Access; onChange: (v: Access) => void }) {
  const { t } = useAdmin();
  const toggle = (p: Permission) => {
    const has = value.permissions.includes(p);
    onChange({ ...value, job: "custom", permissions: has ? value.permissions.filter((x) => x !== p) : [...value.permissions, p] });
  };
  return (
    <>
      <Field label={t("admin.team.role")}>
        <Select value={value.role} onChange={(e) => onChange({ ...value, role: e.target.value as AdminRole })}>
          <option value="staff">{t("admin.role.staff")}</option>
          <option value="owner">{t("admin.role.owner")}</option>
        </Select>
      </Field>
      {value.role === "staff" ? (
        <>
          <Field label={t("admin.team.preset")}>
            <Select
              value={value.job}
              onChange={(e) => {
                const job = e.target.value;
                onChange({ ...value, job, permissions: job in ROLE_PRESETS ? [...ROLE_PRESETS[job as RolePreset]] : value.permissions });
              }}
            >
              {(Object.keys(ROLE_PRESETS) as RolePreset[]).map((k) => (
                <option key={k} value={k}>
                  {t(`job.${k}`)}
                </option>
              ))}
              <option value="custom">{t("job.custom")}</option>
            </Select>
          </Field>
          <div className="grid gap-4 sm:col-span-2 sm:grid-cols-3">
            {PERMISSION_GROUPS.map((g) => (
              <fieldset key={g.group} className="grid content-start gap-2">
                <legend className="mb-1 text-xs font-semibold text-muted uppercase">{t(`perm.group.${g.group as "orders"}`)}</legend>
                {g.perms.map((p) => (
                  <label key={p} className="flex items-start gap-2 text-sm">
                    <input type="checkbox" className="mt-1" checked={value.permissions.includes(p)} onChange={() => toggle(p)} />
                    <span>{t(`perm.${p}`)}</span>
                  </label>
                ))}
              </fieldset>
            ))}
          </div>
        </>
      ) : (
        <p className="self-end text-sm text-muted sm:col-span-2">{t("admin.team.ownerHint")}</p>
      )}
    </>
  );
}
