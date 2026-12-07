import { authorizeCron } from "@/lib/push-dispatch-auth";
import { refreshTsunamiNow } from "@/lib/ingest/scheduler";
import { advisoryRecorder } from "@/lib/advisories/recorder";
import { getIncidents, getSourceHealth } from "@/lib/ingest/store";
import { dispatchPushAlert, pushConfigured } from "@/lib/push-sender";
import { claimPushKey, releasePushKey } from "@/lib/push-sent-store";
import { sendTelegram, telegramConfigured, telegramText } from "@/lib/telegram";
import { tsunamiPushAlerts } from "@/lib/tsunami-push";
import type { AlertEvent } from "@/types/incident";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/*
 * Every minute an outside scheduler calls this route with
 * `Authorization: Bearer <CRON_SECRET>`. It checks PHIVOLCS Tsunami
 * Information and sends each new tsunami warning or advisory once:
 * - as a closed-tab Web Push (when NEXT_PUBLIC_BACKGROUND_PUSH=on and the VAPID keys are set);
 * - as a post in the Telegram channel (when TELEGRAM_BOT_TOKEN and TELEGRAM_CHANNEL_ID are set).
 * Each channel keeps its own "already sent" record, so one failing does not
 * stop or repeat the other. The response holds counts only: never subscriber
 * endpoints or the bot token.
 */

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

async function webPush(alerts: AlertEvent[]) {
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
  return pushed;
}

async function telegram(alerts: AlertEvent[]) {
  const posted: Array<Record<string, unknown>> = [];
  for (const alert of alerts) {
    const key = `telegram:${alert.dedupeKey}`;
    if (!(await claimPushKey(key))) continue; // posted before
    const r = await sendTelegram(telegramText(alert));
    if (r.ok) {
      posted.push({ key, ok: true });
    } else {
      // Network trouble or a Telegram error: try again next minute. A
      // rejected request (e.g. bot not in the channel) is not repeated.
      if (r.retry) await releasePushKey(key);
      posted.push({ key, ok: false, error: r.error });
    }
  }
  return posted;
}

async function run(request: Request) {
  const auth = authorizeCron(request.headers.get("authorization"));
  if (!auth.ok) return json({ error: auth.error, message: auth.message }, auth.status);

  const checkStart = Date.now();
  await refreshTsunamiNow();
  const source = getSourceHealth().find((s) => s.source === "PHIVOLCS_TSUNAMI");
  const inEffect = getIncidents().filter((i) => i.event_type === "tsunami");
  const alerts = tsunamiPushAlerts(inEffect);

  const pushOn = pushConfigured();
  const telegramOn = telegramConfigured();
  const body = {
    source: source ? { healthy: source.status === "healthy", notes: source.notes } : null,
    inEffect: inEffect.length,
    wouldSend: alerts.length,
    push: pushOn ? "on" : "not_configured",
    pushed: pushOn ? await webPush(alerts) : [],
    telegram: telegramOn ? "on" : "not_configured",
    posted: telegramOn ? await telegram(alerts) : [],
  };
  // Record tsunami bulletin versions every minute (a short-lived bulletin is
  // not missed between 3-minute refreshes). After the alerts are sent, so a
  // slow database never delays them; a failure is logged, not returned.
  await advisoryRecorder.run(checkStart, ["PHIVOLCS_TSUNAMI"]);
  return json(body);
}

export async function GET(request: Request) {
  return run(request);
}

export async function POST(request: Request) {
  return run(request);
}
