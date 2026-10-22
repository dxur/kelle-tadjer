import { Form, redirect, useNavigation } from "react-router";
import { fontHref } from "~/lib/settings";
import { Button, Field, Input } from "~/components/ui";
import { makeI18n } from "~/lib/i18n";
import { clientIp, countAdmins, createSession, getAdmin, login, recordFailure, underLimit } from "~/lib/server/auth.server";
import { envOf } from "~/lib/server/db.server";
import { getSettings } from "~/lib/server/settings.server";
import type { Route } from "./+types/login";

export async function loader({ request, context }: Route.LoaderArgs) {
  const env = envOf(context);
  if (await getAdmin(env, request)) throw redirect("/admin");
  if ((await countAdmins(env)) === 0) throw redirect("/admin/setup");
  const settings = await getSettings(env);
  return { htmlLocale: settings.defaultLocale };
}

function safeNext(next: string | null) {
  return next && next.startsWith("/admin") && !next.startsWith("//") ? next : "/admin";
}

export async function action({ request, context }: Route.ActionArgs) {
  const env = envOf(context);
  const form = await request.formData();
  const ip = clientIp(request);
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  // Only failed attempts count: per IP and per account, 8 tries per 15 minutes.
  const keys = [`login:ip:${ip}`, `login:email:${email}`];
  for (const k of keys) if (!(await underLimit(env, k, 8))) return { error: "admin.login.tooMany" as const };
  const id = await login(env, email, String(form.get("password") ?? ""));
  if (!id) {
    await Promise.all(keys.map((k) => recordFailure(env, k, 15 * 60)));
    return { error: "admin.login.invalid" as const };
  }
  const cookie = await createSession(env, id, request);
  const next = safeNext(new URL(request.url).searchParams.get("next"));
  throw redirect(next, { headers: { "Set-Cookie": cookie } });
}

export const meta: Route.MetaFunction = () => [{ title: "Login" }, { name: "robots", content: "noindex" }];

export default function Login({ loaderData, actionData }: Route.ComponentProps) {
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
      <Form method="post" className="card relative w-full max-w-sm p-7 shadow-lg shadow-primary/5">
        <img src="/brand/tadjer-wordmark.svg" alt="Tadjer" className="mx-auto mb-6 h-9 w-auto" />
        <h1 className="text-xl font-bold">{t("admin.login.title")}</h1>
        <p className="mt-1 mb-6 text-sm text-muted">{t("admin.login.subtitle")}</p>
        <div className="grid gap-4">
          <Field label={t("admin.email")}>
            <Input name="email" type="email" autoComplete="username" required dir="ltr" />
          </Field>
          <Field label={t("admin.password")}>
            <Input name="password" type="password" autoComplete="current-password" required dir="ltr" />
          </Field>
          {actionData?.error ? <p className="rounded-lg bg-red-50 p-2.5 text-sm text-red-700">{t(actionData.error)}</p> : null}
          <Button type="submit" loading={busy} className="w-full">
            {t("admin.login.submit")}
          </Button>
        </div>
      </Form>
    </div>
  );
}
