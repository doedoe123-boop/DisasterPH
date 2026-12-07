import { createHmac } from "node:crypto";
import type { NextRequest } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase";

/**
 * Rate limits for the public write routes (community reports, moderator
 * sign-in, push subscriptions).
 *
 * With Supabase configured, hits are counted in Postgres
 * (supabase/006_rate_limits.sql), so every serverless instance shares one
 * count. Clients are identified by an HMAC of bucket + IP (IPv6: its /64
 * prefix) made with a server-only key, so no IP address is stored. A client
 * the database has refused is remembered in memory until its window ends,
 * so repeated refused requests don't write to the database.
 *
 * Without Supabase, or if the database call fails (e.g. 006 not run yet),
 * the in-memory limiter below is used: it only counts requests that reach the
 * same instance, but it never blocks a request because the database is down.
 */

export interface RateLimitOptions {
  maxRequests: number;
  windowMs: number;
}

export interface RateLimitResult {
  allowed: boolean;
  retryAfterMs: number;
  /** Where the count was kept. */
  store: "database" | "memory";
}

/**
 * The client's IP.
 *
 * On Vercel: the `x-real-ip` header, which Vercel's edge sets to the client's
 * address. This is exactly what `ipAddress()` from @vercel/functions returns
 * (headers.js: `headers.get("x-real-ip")`); read here directly to avoid that
 * package's dependencies. A client-sent `x-forwarded-for` is never used there.
 *
 * Elsewhere (local development, `next start`): the first `x-forwarded-for`
 * entry, then `x-real-ip`. These headers are not trustworthy without a proxy
 * that sets them, which is fine for development only.
 */
export function clientIp(request: NextRequest | Request, onVercel: boolean = process.env.VERCEL === "1"): string {
  if (onVercel) return request.headers.get("x-real-ip")?.trim() || "unknown";
  return (
    request.headers.get("x-forwarded-for")?.split(",")[0].trim() ||
    request.headers.get("x-real-ip")?.trim() ||
    "unknown"
  );
}

/**
 * The part of an IP address that identifies one client: IPv4 as is, IPv6
 * cut to its /64 prefix (one household or device usually controls a whole
 * /64, so counting single IPv6 addresses would let it rotate past the limit).
 */
export function clientKey(ip: string): string {
  const v = ip.trim().toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  if (!v.includes(":")) return v;
  const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return mapped[1];
  const [head, tail = ""] = v.split("::");
  const left = head ? head.split(":") : [];
  const right = v.includes("::") ? (tail ? tail.split(":") : []) : [];
  const groups = v.includes("::") ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right] : left;
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return v;
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":") + "::/64";
}

/** A slow database must not hold up the route: fall back to memory after this. */
const DB_TIMEOUT_MS = 1500;

// Clients the database has refused, until their window ends: later requests
// are refused here without another database write.
const blockedUntil = new Map<string, number>();

/** Count one request for (bucket, client) and say whether it is allowed. */
export async function checkRateLimit(bucket: string, ip: string, options: RateLimitOptions): Promise<RateLimitResult> {
  const client = clientKey(ip);
  const key = hashKey(bucket, client);
  if (key) {
    const now = Date.now();
    const until = blockedUntil.get(key);
    if (until !== undefined) {
      if (until > now) return { allowed: false, retryAfterMs: until - now, store: "database" };
      blockedUntil.delete(key);
    }
    try {
      const { data, error } = await getSupabaseAdmin()
        .rpc("rate_limit_hit", {
          p_bucket: bucket,
          p_key_hash: key,
          p_max: options.maxRequests,
          p_window_seconds: Math.max(1, Math.ceil(options.windowMs / 1000)),
        })
        .abortSignal(AbortSignal.timeout(DB_TIMEOUT_MS));
      const row = Array.isArray(data) ? data[0] : data;
      if (!error && row && typeof row.allowed === "boolean") {
        const retryAfterMs = row.allowed ? 0 : Number(row.retry_after_seconds) * 1000;
        if (!row.allowed) {
          if (blockedUntil.size > 10_000) blockedUntil.clear();
          blockedUntil.set(key, now + retryAfterMs);
        }
        return { allowed: row.allowed, retryAfterMs, store: "database" };
      }
      warnFallback(error?.message ?? "unexpected reply");
    } catch (e) {
      warnFallback(e instanceof Error ? e.message : String(e));
    }
  }
  return { ...memoryRateLimit(`${bucket}:${client}`, options), store: "memory" };
}

/** HMAC-SHA256 of bucket + client, or null when the database is not configured. */
function hashKey(bucket: string, client: string): string | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) return null;
  return createHmac("sha256", rateLimitSecret(serviceKey)).update(`disasterph-rate-limit:v1\n${bucket}\n${client}`).digest("hex");
}

/** Minimum length for RATE_LIMIT_SECRET; a shorter value is ignored. */
export const MIN_RATE_LIMIT_SECRET_LENGTH = 32;

/**
 * The HMAC key: RATE_LIMIT_SECRET when set (32+ characters), so it can be
 * rotated on its own, else the service-role key. Rotating either only resets
 * the counters (old rows no longer match and expire within a day).
 */
export function rateLimitSecret(serviceKey: string): string {
  const own = process.env.RATE_LIMIT_SECRET?.trim();
  return own && own.length >= MIN_RATE_LIMIT_SECRET_LENGTH ? own : serviceKey;
}

// At most one warning a minute per instance, with how many requests fell back.
let lastWarnAt = 0;
let fallbacks = 0;
function warnFallback(reason: string) {
  fallbacks++;
  const now = Date.now();
  if (now - lastWarnAt < 60_000) return;
  lastWarnAt = now;
  console.warn(`[rate-limit] database limiter unavailable (${fallbacks} request(s) since the last warning), using in-memory limits: ${reason}`);
  fallbacks = 0;
}

/* ── In-memory fallback (per instance, sliding window) ── */

interface Entry {
  timestamps: number[];
  windowMs: number;
}

const store = new Map<string, Entry>();
const CLEANUP_INTERVAL = 5 * 60 * 1000;
let lastCleanup = Date.now();

function cleanup(now: number) {
  if (now - lastCleanup < CLEANUP_INTERVAL) return;
  lastCleanup = now;
  for (const [key, entry] of store) {
    entry.timestamps = entry.timestamps.filter((t) => t > now - entry.windowMs);
    if (entry.timestamps.length === 0) store.delete(key);
  }
}

export function memoryRateLimit(key: string, { maxRequests, windowMs }: RateLimitOptions): { allowed: boolean; retryAfterMs: number } {
  const now = Date.now();
  cleanup(now);
  const entry = store.get(key) ?? { timestamps: [], windowMs };
  entry.windowMs = windowMs;
  store.set(key, entry);
  entry.timestamps = entry.timestamps.filter((t) => t > now - windowMs);
  if (entry.timestamps.length >= maxRequests) {
    return { allowed: false, retryAfterMs: entry.timestamps[0] + windowMs - now };
  }
  entry.timestamps.push(now);
  return { allowed: true, retryAfterMs: 0 };
}
