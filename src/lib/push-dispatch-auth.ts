import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Server-only authorization for /api/push/dispatch.
 *
 * Dispatch fans a notification out to every stored subscriber, so it must only
 * be callable by a trusted server-side job holding PUSH_DISPATCH_SECRET. The
 * secret is never exposed through a NEXT_PUBLIC_ variable or sent to browsers.
 * When the secret is unset or too short, dispatch fails closed.
 */

export const MIN_PUSH_DISPATCH_SECRET_LENGTH = 32;

export type PushDispatchAuthResult =
  | { ok: true }
  | { ok: false; status: 401 | 503; error: string; message: string };

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

export function authorizePushDispatch(
  authorizationHeader: string | null,
  secret: string | undefined = process.env.PUSH_DISPATCH_SECRET,
): PushDispatchAuthResult {
  if (!secret || secret.length < MIN_PUSH_DISPATCH_SECRET_LENGTH) {
    return {
      ok: false,
      status: 503,
      error: "push_dispatch_disabled",
      message: "Push dispatch is not configured.",
    };
  }

  const match = /^Bearer (.+)$/.exec(authorizationHeader ?? "");
  // Compare fixed-length digests so neither content nor length leaks via timing.
  if (!match || !timingSafeEqual(digest(match[1]), digest(secret))) {
    return {
      ok: false,
      status: 401,
      error: "unauthorized",
      message: "Missing or invalid dispatch credentials.",
    };
  }

  return { ok: true };
}

/**
 * Server-only authorization for /api/cron/tsunami, called every minute by an
 * outside scheduler with `Authorization: Bearer <CRON_SECRET>`. A separate,
 * lower-privilege secret: the cron route only checks PHIVOLCS and pushes its
 * bulletins; it cannot send a message of the caller's choosing. Fails closed
 * when CRON_SECRET is unset or shorter than 32 characters.
 */
export function authorizeCron(
  authorizationHeader: string | null,
  secret: string | undefined = process.env.CRON_SECRET,
): PushDispatchAuthResult {
  // Ignore spaces or line breaks pasted around the secret in the host's settings.
  const result = authorizePushDispatch(authorizationHeader, secret?.trim());
  if (result.ok) return result;
  return result.status === 503
    ? { ...result, error: "cron_disabled", message: "Cron is not configured." }
    : { ...result, message: "Missing or invalid cron credentials." };
}
