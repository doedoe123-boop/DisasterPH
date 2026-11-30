import type { AlertEvent } from "@/types/incident";
import { SITE_URL } from "@/lib/site-meta";
import { alertUrl } from "@/lib/alert-url";

/*
 * Posts to a Telegram channel (server only). The bot token and channel come
 * from TELEGRAM_BOT_TOKEN and TELEGRAM_CHANNEL_ID; the token is never logged
 * or returned. Plain text only (no parse_mode), so text from PHIVOLCS cannot
 * become formatting or links of its own.
 */

const TELEGRAM_TIMEOUT_MS = 10_000;
/** Telegram's limit is 4096 characters per message. */
const MAX_TEXT = 3_500;
/** "123456789:AA..." */
const TOKEN_SHAPE = /^\d{5,}:[A-Za-z0-9_-]{30,}$/;
/** "@channelname" or a numeric chat id ("-100..."). */
const CHAT_SHAPE = /^(@[A-Za-z][A-Za-z0-9_]{4,31}|-?\d{5,20})$/;

function settings(): { token: string; chat: string } | null {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim() ?? "";
  const chat = process.env.TELEGRAM_CHANNEL_ID?.trim() ?? "";
  return TOKEN_SHAPE.test(token) && CHAT_SHAPE.test(chat) ? { token, chat } : null;
}

/** Both settings present and well-formed. */
export function telegramConfigured(): boolean {
  return settings() !== null;
}

/** Only https links on PHIVOLCS hosts are included in posts. */
function phivolcsLink(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && /(^|\.)phivolcs\.dost\.gov\.ph$/.test(url.hostname) ? url.toString() : null;
  } catch {
    return null;
  }
}

/** The channel post for one alert: PHIVOLCS's words, links, and what this channel is not. */
export function telegramText(alert: AlertEvent): string {
  const icon = alert.incidentSeverity === "critical" ? "🔴" : "🟠";
  const source = phivolcsLink(alert.sourceUrl);
  const text = [
    `${icon} ${alert.incidentTitle}`,
    "",
    alert.message,
    "",
    source ? `PHIVOLCS: ${source}` : null,
    `DisasterPH: ${SITE_URL}${alertUrl(alert.incidentId)}`,
    "",
    "Unofficial relay; may be delayed. Follow PHIVOLCS, NDRRMC, the emergency alerts on your phone and your local DRRMO.",
  ].filter((l) => l !== null).join("\n");
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text;
}

export type TelegramResult =
  | { ok: true }
  /** retry: worth trying again next run (network, rate limit, Telegram error); false for a rejected request. */
  | { ok: false; retry: boolean; error: string };

/** Send one plain-text message to the configured channel. */
export async function sendTelegram(text: string): Promise<TelegramResult> {
  const s = settings();
  if (!s) return { ok: false, retry: false, error: "not_configured" };
  let res: Response;
  try {
    res = await fetch(`https://api.telegram.org/bot${s.token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: s.chat, text, link_preview_options: { is_disabled: true } }),
      signal: AbortSignal.timeout(TELEGRAM_TIMEOUT_MS),
    });
  } catch {
    // Never pass the error on: its text could include the request URL (and so the token).
    return { ok: false, retry: true, error: "network" };
  }
  if (res.ok) return { ok: true };
  return { ok: false, retry: res.status === 429 || res.status >= 500, error: `telegram_${res.status}` };
}
