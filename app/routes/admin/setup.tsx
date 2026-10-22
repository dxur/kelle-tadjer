import { Form, redirect, useNavigation } from "react-router";
import { fontHref } from "~/lib/settings";
import { Button, Field, Input, Select } from "~/components/ui";
import { isLocale, LOCALE_LABELS, LOCALES, makeI18n } from "~/lib/i18n";
import { countAdmins, createAdmin, createSession } from "~/lib/server/auth.server";
import { envOf } from "~/lib/server/db.server";
import type { Route } from "./+types/setup";

/** First-run: create the owner account. Only works while no admin exists, and requires SETUP_TOKEN. */
export async function loader({ context }: Route.LoaderArgs) {
  const env = envOf(context);
  if ((await countAdmins(env)) > 0) throw redirect("/admin/login");
  return { htmlLocale: "ar" as const, tokenRequired: Boolean(env.SETUP_TOKEN) };
}

export async function action({ request, context }: Route.ActionArgs) {
  const env = envOf(context);
  if ((await countAdmins(env)) > 0) throw redirect("/admin/login");
  if (!env.SETUP_TOKEN) return { error: "admin.setup.noToken" as const };
  const form = await request.formData();
  if (String(form.get("token") ?? "") !== env.SETUP_TOKEN) return { error: "admin.setup.badToken" as const };
  const password = String(form.get("password") ?? "");
  if (password.length < 10) return { error: "admin.passwordTooShort" as const };
  const locale = String(form.get("locale"));
  const id = await createAdmin(env, {
    email: String(form.get("email") ?? ""),
    name: String(form.get("name") ?? "") || "Owner",
    password,
    role: "owner",
    locale: isLocale(locale) ? locale : "ar",
  });
  const cookie = await createSession(env, id, request);
  throw redirect("/admin/settings", { headers: { "Set-Cookie": cookie } });
}

export const meta: Route.MetaFunction = () => [{ title: "Setup" }, { name: "robots", content: "noindex" }];

export default function Setup({ loaderData, actionData }: Route.ComponentProps) {
  const { t } = makeI18n(loaderData.htmlLocale);
  const busy = useNavigation().state !== "idle";
  return (
    <div className="admin-theme grid min-h-dvh place-items-center bg-bg p-4">
      <link rel="stylesheet" href={fontHref("IBM Plex Sans Arabic")} precedence="default" />
      <link rel="icon" href="/brand/tadjer-mark.svg" type="image/svg+xml" />
      <div
        aria-hidden
        className="pointer-events-none fixed inset-0 -z-0"
        style={{ background: "radial-gradient(60% 50% at 50% 0%, rgba(12,87,187,.10), transparent 70%)" }}
      />
      <Form method="post" className="card relative w-full max-w-md p-7 shadow-lg shadow-primary/5">
        <img src="/brand/tadjer-wordmark.svg" alt="Tadjer" className="mx-auto mb-6 h-9 w-auto" />
        <h1 className="text-xl font-bold">{t("admin.setup.title")}</h1>
        <p className="mt-1 mb-6 text-sm text-muted">{t("admin.setup.subtitle")}</p>
        {!loaderData.tokenRequired ? <p className="mb-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-800">{t("admin.setup.noToken")}</p> : null}
        <div className="grid gap-4">
          <Field label={t("admin.setup.token")} hint="wrangler secret put SETUP_TOKEN">
            <Input name="token" type="password" required dir="ltr" />
          </Field>
          <Field label={t("admin.name")}>
            <Input name="name" required />
          </Field>
          <Field label={t("admin.email")}>
            <Input name="email" type="email" required dir="ltr" autoComplete="username" />
          </Field>
          <Field label={t("admin.password")} hint={t("admin.passwordHint")}>
            <Input name="password" type="password" required minLength={10} dir="ltr" autoComplete="new-password" />
          </Field>
          <Field label={t("admin.language")}>
            <Select name="locale" defaultValue="ar">
              {LOCALES.map((l) => (
                <option key={l} value={l}>
                  {LOCALE_LABELS[l]}
                </option>
              ))}
            </Select>
          </Field>
          {actionData?.error ? <p className="rounded-lg bg-red-50 p-2.5 text-sm text-red-700">{t(actionData.error)}</p> : null}
          <Button type="submit" loading={busy}>
            {t("admin.setup.submit")}
          </Button>
        </div>
      </Form>
    </div>
  );
}
