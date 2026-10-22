import { KeyRound, Plus, Trash2, UserX } from "lucide-react";
import { useState } from "react";
import { redirect } from "react-router";
import { PageHeader, td, th } from "~/components/admin/kit";
import { Badge, Button, Card, CardHeader, Field, IconButton, Input, Modal, Select } from "~/components/ui";
import { useAdmin, useJsonAction, type ActionResult } from "~/lib/admin";
import { isLocale, LOCALE_LABELS, LOCALES } from "~/lib/i18n";
import { createAdmin, hashPassword, passwordIterations, requireAdmin, verifyPassword, type AdminRole } from "~/lib/server/auth.server";
import { all, envOf, first } from "~/lib/server/db.server";
import type { Route } from "./+types/team";

export async function loader({ request, context }: Route.LoaderArgs) {
  const env = envOf(context);
  const me = await requireAdmin(env, request, undefined, { allowLocked: true });
  const team =
    me.role === "owner"
      ? await all<{ id: string; email: string; name: string; role: AdminRole; is_active: number; last_login_at: number | null }>(
          env.DB,
          "SELECT id, email, name, role, is_active, last_login_at FROM admins ORDER BY created_at",
        )
      : [];
  return { team };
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
      await createAdmin(env, {
        email: b.email,
        name: b.name || b.email,
        password: b.password,
        role: b.role === "owner" ? "owner" : "staff",
        locale: isLocale(b.locale) ? b.locale : me.locale,
      });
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
  const [creating, setCreating] = useState<{ email: string; name: string; password: string; role: AdminRole; locale: string } | null>(null);
  const [resetting, setResetting] = useState<{ id: string; password: string } | null>(null);
  const me = useJsonAction({ onSuccess: () => setProfile((p) => ({ ...p, currentPassword: "", newPassword: "" })) });
  const act = useJsonAction({
    onSuccess: () => {
      setCreating(null);
      setResetting(null);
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
          <Card>
            <CardHeader
              title={t("admin.team.members")}
              description={t("admin.team.rolesHint")}
              actions={
                <Button size="sm" onClick={() => setCreating({ email: "", name: "", password: "", role: "staff", locale: admin.locale })}>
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
                    <th className={th}>{t("admin.team.lastLogin")}</th>
                    <th className="w-28" />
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
                        <Badge tone={m.role === "owner" ? "violet" : "gray"}>{t(`admin.role.${m.role}`)}</Badge>
                        {!m.is_active ? <Badge tone="red" className="ms-1">{t("admin.team.disabled")}</Badge> : null}
                      </td>
                      <td className={`${td} text-xs text-muted`}>{m.last_login_at ? date(m.last_login_at) : "—"}</td>
                      <td className="px-2">
                        {m.id !== admin.id ? (
                          <div className="flex justify-end">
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
            <Field label={t("admin.team.role")}>
              <Select value={creating.role} onChange={(e) => setCreating({ ...creating, role: e.target.value as AdminRole })}>
                <option value="staff">{t("admin.role.staff")}</option>
                <option value="owner">{t("admin.role.owner")}</option>
              </Select>
            </Field>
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
    </>
  );
}
