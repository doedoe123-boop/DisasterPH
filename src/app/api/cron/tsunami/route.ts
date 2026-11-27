import { authorizeCron } from "@/lib/push-dispatch-auth";
import { refreshTsunamiNow } from "@/lib/ingest/scheduler";
import { getIncidents, getSourceHealth } from "@/lib/ingest/store";
import { dispatchPushAlert, pushConfigured } from "@/lib/push-sender";
import { claimPushKey, releasePushKey } from "@/lib/push-sent-store";
import { tsunamiPushAlerts } from "@/lib/tsunami-push";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/*
 * Every minute an outside scheduler calls this route with
 * `Authorization: Bearer <CRON_SECRET>`. It checks PHIVOLCS Tsunami
 * Information and pushes each new tsunami warning or advisory once to
 * browsers with closed-tab alerts on. The response holds counts only: never
 * subscriber endpoints.
 */

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

async function run(request: Request) {
  const auth = authorizeCron(request.headers.get("authorization"));
  if (!auth.ok) return json({ error: auth.error, message: auth.message }, auth.status);

  await refreshTsunamiNow();
  const source = getSourceHealth().find((s) => s.source === "PHIVOLCS_TSUNAMI");
  const inEffect = getIncidents().filter((i) => i.event_type === "tsunami");
  const base = {
    source: source ? { healthy: source.status === "healthy", notes: source.notes } : null,
    inEffect: inEffect.length,
  };

  const alerts = tsunamiPushAlerts(inEffect);
  if (!pushConfigured()) {
    return json({ ...base, push: "not_configured", wouldPush: alerts.length });
  }

  const pushed: Array<Record<string, unknown>> = [];
  for (const alert of alerts) {
    if (!(await claimPushKey(alert.dedupeKey))) continue; // sent before
    try {
      const r = await dispatchPushAlert(alert);
      pushed.push({ key: alert.dedupeKey, sent: r.sent, skipped: r.skipped, failed: r.failed, expired: r.expired, blocked: r.blocked });
    } catch {
      // Nothing was sent (configuration or subscriber list failed): retry next minute.
      await releasePushKey(alert.dedupeKey);
      pushed.push({ key: alert.dedupeKey, error: "push_failed" });
    }
  }
  return json({ ...base, push: "on", pushed });
}

export async function GET(request: Request) {
  return run(request);
}

export async function POST(request: Request) {
  return run(request);
}
