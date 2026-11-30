import type { AlertEvent } from "@/types/incident";
import { regionForMatching } from "@/lib/ingest/regions";
import { alertUrl } from "@/lib/alert-url";

const PREFS_KEY = "disasterph-notification-prefs";
const PUSH_ENDPOINT = "/api/push/subscriptions";

export interface StoredPushSubscription {
  endpoint: string;
  expirationTime: number | null;
  keys: {
    p256dh: string;
    auth: string;
  };
}

export interface NotificationPrefs {
  /** Master toggle */
  enabled: boolean;
  /** Web Push subscription toggle for closed-tab alerts */
  webPushEnabled: boolean;
  /** Minimum severity to notify — "warning" or "critical" */
  minSeverity: "warning" | "critical";
  /** Only notify for these regions. Empty means all regions until saved-place sync fills it. */
  regions: string[];
  /** Notify on escalation triggers */
  escalations: boolean;
  /** Notify when new places are impacted */
  newPlaceImpacts: boolean;
}

const DEFAULT_PREFS: NotificationPrefs = {
  enabled: true,
  webPushEnabled: false,
  minSeverity: "warning",
  regions: [],
  escalations: true,
  newPlaceImpacts: true,
};

export function normalizeNotificationPrefs(
  value: Partial<NotificationPrefs>,
): NotificationPrefs {
  return {
    ...DEFAULT_PREFS,
    ...value,
    regions: Array.isArray(value.regions)
      ? value.regions.filter((region) => typeof region === "string")
      : DEFAULT_PREFS.regions,
  };
}

/*
 * Region names in prefs come from saved places. Version 2 derives them from
 * official PSGC region boundaries; version 1 used rough lat/lon boxes that
 * named many places' regions wrongly (e.g. Bacolod, Davao City, Baguio).
 * Stored v1 regions are recomputed once from the saved places; if that is
 * not possible the filter is cleared (all regions), never narrowed.
 */
const REGIONS_VERSION_KEY = "disasterph-notification-regions-version";
const REGIONS_VERSION = "2";
const SAVED_PLACES_KEY = "disasterph-saved-places";

function migrateRegions(prefs: NotificationPrefs): NotificationPrefs {
  if (localStorage.getItem(REGIONS_VERSION_KEY) === REGIONS_VERSION) return prefs;
  let regions: string[] = [];
  if (prefs.regions.length > 0) {
    try {
      const places = JSON.parse(localStorage.getItem(SAVED_PLACES_KEY) ?? "[]") as Array<{
        latitude?: unknown;
        longitude?: unknown;
      }>;
      regions = Array.from(
        new Set(
          places
            .filter((p) => typeof p.latitude === "number" && typeof p.longitude === "number")
            .map((p) => regionForMatching(p.latitude as number, p.longitude as number)),
        ),
      ).sort();
    } catch {
      regions = [];
    }
  }
  const migrated = { ...prefs, regions };
  localStorage.setItem(PREFS_KEY, JSON.stringify(migrated));
  localStorage.setItem(REGIONS_VERSION_KEY, REGIONS_VERSION);
  return migrated;
}

export function getNotificationPrefs(): NotificationPrefs {
  if (typeof window === "undefined") return DEFAULT_PREFS;
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return DEFAULT_PREFS;
    return migrateRegions(normalizeNotificationPrefs(JSON.parse(raw)));
  } catch {
    return DEFAULT_PREFS;
  }
}

export function saveNotificationPrefs(prefs: NotificationPrefs): void {
  localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  // Anything saved from now on uses current region names.
  localStorage.setItem(REGIONS_VERSION_KEY, REGIONS_VERSION);
}

/** Check browser support for notifications */
export function notificationsSupported(): boolean {
  return typeof window !== "undefined" && "Notification" in window;
}

export function pushSupported(): boolean {
  return (
    notificationsSupported() &&
    typeof navigator !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window
  );
}

/** Current permission state */
export function getPermissionState(): NotificationPermission | "unsupported" {
  if (!notificationsSupported()) return "unsupported";
  return Notification.permission;
}

/** Request notification permission. Returns the new permission state. */
export async function requestPermission(): Promise<NotificationPermission> {
  if (!notificationsSupported()) return "denied";
  return Notification.requestPermission();
}

/** Register the service worker. Returns the registration or null if unsupported. */
export async function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    return null;
  }
  try {
    return await navigator.serviceWorker.register("/sw.js");
  } catch {
    return null;
  }
}

function urlBase64ToUint8Array(value: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (value.length % 4)) % 4);
  const base64 = (value + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = window.atob(base64);
  const output = new Uint8Array(rawData.length);

  for (let i = 0; i < rawData.length; i += 1) {
    output[i] = rawData.charCodeAt(i);
  }

  return output;
}

export function getVapidPublicKey(): string | null {
  return process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || null;
}

export async function getExistingPushSubscription(): Promise<PushSubscription | null> {
  if (!pushSupported()) return null;
  const registration = await navigator.serviceWorker.ready;
  return registration.pushManager.getSubscription();
}

export function serializePushSubscription(
  subscription: PushSubscription,
): StoredPushSubscription {
  return subscription.toJSON() as StoredPushSubscription;
}

export async function savePushSubscription(
  subscription: PushSubscription,
  prefs: NotificationPrefs,
): Promise<void> {
  const response = await fetch(PUSH_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      subscription: serializePushSubscription(subscription),
      // Saved places (and their regions) never leave this device: closed-tab
      // pushes are PHIVOLCS tsunami warnings and advisories for the whole
      // country, so the server needs no regions.
      preferences: { ...prefs, regions: [] },
    }),
  });
  if (!response.ok) throw new Error(`Push subscription was not saved (${response.status}).`);
}

/**
 * Ask the server to forget this browser's subscription. Ownership is proven
 * with the subscription's own endpoint + keys.auth secret, which only this
 * browser and the server know.
 */
export async function deletePushSubscription(
  subscription: PushSubscription,
): Promise<void> {
  const { endpoint, keys } = serializePushSubscription(subscription);
  await fetch(PUSH_ENDPOINT, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ subscription: { endpoint, keys: { auth: keys.auth } } }),
  });
}

export async function subscribeToPush(
  prefs: NotificationPrefs,
): Promise<PushSubscription> {
  const vapidPublicKey = getVapidPublicKey();
  if (!vapidPublicKey) {
    throw new Error("Missing NEXT_PUBLIC_VAPID_PUBLIC_KEY.");
  }

  const registration = await registerServiceWorker();
  if (!registration) {
    throw new Error("Service worker registration is unavailable.");
  }

  const permission = await requestPermission();
  if (permission !== "granted") {
    throw new Error("Notification permission was not granted.");
  }

  const existing = await registration.pushManager.getSubscription();
  const subscription =
    existing ??
    (await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
    }));

  await savePushSubscription(subscription, prefs);
  return subscription;
}

export async function unsubscribeFromPush(): Promise<void> {
  const subscription = await getExistingPushSubscription();
  if (!subscription) return;

  try {
    await deletePushSubscription(subscription);
  } catch {
    // Offline or server error: still unsubscribe locally below.
  }
  // Unsubscribing at the browser invalidates the endpoint with the push
  // service, so the user stops receiving pushes even if the server record
  // could not be removed (it is cleaned up on the next 404/410 from delivery).
  await subscription.unsubscribe();
}

/**
 * Background (closed-tab) Web Push: PHIVOLCS tsunami warnings and advisories,
 * sent by /api/cron/tsunami (called every minute by an outside scheduler).
 * On only when the deployment sets NEXT_PUBLIC_BACKGROUND_PUSH=on together
 * with the VAPID keys, CRON_SECRET and the push_sent table
 * (docs/operations/background-push.md). While off, the UI offers open-tab
 * alerts only and creates no push subscriptions.
 */
export const BACKGROUND_PUSH_AVAILABLE = process.env.NEXT_PUBLIC_BACKGROUND_PUSH === "on";

/** Closed-tab alerts can be offered in this browser. */
export function backgroundPushOffered(): boolean {
  return BACKGROUND_PUSH_AVAILABLE && pushSupported() && Boolean(getVapidPublicKey());
}

/** Some browsers never answer a push subscription request (no push service). */
const SUBSCRIBE_TIMEOUT_MS = 15_000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Push subscription timed out.")), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}

/**
 * Turn alerts on: notification permission and `enabled`, plus a closed-tab
 * push subscription when that is offered. If the subscription can't be made
 * (push service or server unavailable), open-tab alerts are still turned on
 * and `webPushEnabled` stays false.
 */
export async function enableAlerts(
  prefs: NotificationPrefs,
): Promise<NotificationPrefs> {
  if (backgroundPushOffered()) {
    const permission = await requestPermission();
    if (permission !== "granted") {
      throw new Error("Notification permission was not granted.");
    }
    const next = { ...prefs, enabled: true, webPushEnabled: true };
    const attempt = subscribeToPush(next);
    try {
      await withTimeout(attempt, SUBSCRIBE_TIMEOUT_MS);
      saveNotificationPrefs(next);
      return next;
    } catch {
      // If a timed-out request still succeeds later, undo it: the screen says closed-tab alerts are off.
      attempt.then(() => unsubscribeFromPush()).catch(() => {});
      const fallback = { ...prefs, enabled: true, webPushEnabled: false };
      saveNotificationPrefs(fallback);
      return fallback;
    }
  }

  const permission = await requestPermission();
  if (permission !== "granted") {
    throw new Error("Notification permission was not granted.");
  }

  const next = { ...prefs, enabled: true };
  saveNotificationPrefs(next);
  return next;
}

/** Check if an alert passes the user's notification preferences */
export function alertPassesPrefs(
  alert: AlertEvent,
  prefs: NotificationPrefs,
): boolean {
  if (!prefs.enabled) return false;
  if (prefs.regions.length > 0) {
    const regions = [alert.incidentRegion, ...(alert.incidentRegions ?? [])];
    if (!regions.some((region) => prefs.regions.includes(region))) return false;
  }

  // Severity gate
  if (prefs.minSeverity === "critical" && alert.incidentSeverity !== "critical")
    return false;

  // Trigger-specific gates
  if (alert.trigger === "escalation" && !prefs.escalations) return false;
  if (alert.trigger === "new-place-impact" && !prefs.newPlaceImpacts)
    return false;

  return true;
}

/** Fire a browser notification for an alert event */
export function showAlertNotification(alert: AlertEvent): void {
  if (!notificationsSupported()) return;
  if (Notification.permission !== "granted") return;

  const tag = `disasterph:${alert.dedupeKey}`;
  const url = alertUrl(alert.incidentId);

  const notification = new Notification(alert.incidentTitle, {
    body: alert.message,
    icon: "/icon.svg",
    badge: "/icon.svg",
    tag,
    data: { incidentId: alert.incidentId, url },
    requireInteraction: alert.incidentSeverity === "critical",
  });
  notification.onclick = () => {
    window.focus();
    window.location.assign(url);
    notification.close();
  };
}
