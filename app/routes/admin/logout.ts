import { redirect } from "react-router";
import { destroySession } from "~/lib/server/auth.server";
import { envOf } from "~/lib/server/db.server";
import type { Route } from "./+types/logout";

export async function action({ request, context }: Route.ActionArgs) {
  const cookie = await destroySession(envOf(context), request);
  throw redirect("/admin/login", { headers: { "Set-Cookie": cookie } });
}

export function loader() {
  return redirect("/admin");
}
