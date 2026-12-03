import { authorizeCron } from "@/lib/push-dispatch-auth";
import { refreshDueSources } from "@/lib/ingest/scheduler";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/*
 * Every minute the Supabase pg_cron job calls this route with
 * `Authorization: Bearer <CRON_SECRET>`. It loads the saved snapshot, fetches
 * only the sources that are due (PHIVOLCS tsunami information every minute,
 * everything else every 3 minutes, judged by each source's last fetch in the
 * snapshot, not this instance's memory) and saves the snapshot again. Pages
 * and /api/incidents read that snapshot, so visitors never wait for the
 * agencies' sites. The response lists source names and counts only.
 */

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

async function run(request: Request) {
  const auth = authorizeCron(request.headers.get("authorization"));
  if (!auth.ok) return json({ error: auth.error, message: auth.message }, auth.status);

  const started = Date.now();
  const result = await refreshDueSources();
  const ms = Date.now() - started;
  console.log(
    `[cron/refresh] fetched: ${result.fetched.join(", ") || "none"}; skipped: ${result.skipped.join(", ") || "none"}; saved: ${result.saved}; ${ms} ms`,
  );
  return json({ ...result, ms });
}

export async function GET(request: Request) {
  return run(request);
}

export async function POST(request: Request) {
  return run(request);
}
