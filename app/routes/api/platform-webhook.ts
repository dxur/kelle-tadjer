import { envOf } from "~/lib/server/db.server";
import { handlePlatformWebhook } from "~/lib/server/platform.server";
import type { Route } from "./+types/platform-webhook";

/** Receives signed license updates from the Tadjer platform API (see docs/src/platform-api.md). */
export async function action({ request, context }: Route.ActionArgs) {
  return handlePlatformWebhook(envOf(context), request);
}

export function loader() {
  return new Response(null, { status: 405 });
}
