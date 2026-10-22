import { requireAdmin } from "~/lib/server/auth.server";
import { envOf } from "~/lib/server/db.server";
import type { Route } from "./+types/not-found";

/** Unknown /admin/* URL: 404 rendered by the admin error boundary (admin look, sidebar kept). */
export async function loader({ request, context }: Route.LoaderArgs) {
  await requireAdmin(envOf(context), request, undefined, { allowLocked: true });
  throw new Response("Not found", { status: 404 });
}

export default function NotFound() {
  return null;
}
