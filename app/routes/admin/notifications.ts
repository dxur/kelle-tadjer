import { requireAdmin } from "~/lib/server/auth.server";
import { envOf } from "~/lib/server/db.server";
import { getNotifications } from "~/lib/server/notifications.server";
import type { Route } from "./+types/notifications";

export async function loader({ request, context }: Route.LoaderArgs) {
  const env = envOf(context);
  await requireAdmin(env, request, undefined, { allowLocked: true });
  return Response.json(await getNotifications(env), { headers: { "cache-control": "no-store" } });
}
