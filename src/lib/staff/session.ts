import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * DisasterPH staff sessions (F2). Server-only.
 *
 * After a staff member signs in with Supabase Auth (magic link, plus TOTP for
 * admins), /api/staff/session verifies their Supabase token once and issues
 * this cookie: user id, the staff row's session_version, and an expiry,
 * HMAC-signed with STAFF_SESSION_SECRET. Every staff request then checks the
 * signature and re-reads the person's role and status from staff_members
 * (src/lib/staff/access.ts), so deactivation, a role change or "sign out
 * everywhere" (session_version + 1) take effect on the next request.
 */

export type StaffRole = "reviewer" | "moderator" | "admin";

const RANK: Record<StaffRole, number> = { reviewer: 1, moderator: 2, admin: 3 };

/** Roles are hierarchical: an admin can do what a moderator can, and so on. */
export function hasRole(role: StaffRole, atLeast: StaffRole): boolean {
  return RANK[role] >= RANK[atLeast];
}

export function isStaffRole(value: unknown): value is StaffRole {
  return value === "reviewer" || value === "moderator" || value === "admin";
}

/**
 * In production the __Host- prefix: the browser accepts the cookie only if it
 * is Secure, has no Domain and Path=/, so no other subdomain can set it.
 */
export const STAFF_COOKIE = process.env.NODE_ENV === "production" ? "__Host-disasterph_staff" : "disasterph_staff";
export const STAFF_SESSION_TTL_SECONDS = 8 * 60 * 60;
export const MIN_STAFF_SESSION_SECRET_LENGTH = 32;
const CONTEXT = "disasterph-staff-session:v1";

function secret(): string | null {
  const s = process.env.STAFF_SESSION_SECRET;
  return s && s.length >= MIN_STAFF_SESSION_SECRET_LENGTH ? s : null;
}

/** Whether staff sign-in can work at all (secret and Supabase configured). */
export function staffSignInConfigured(): boolean {
  return secret() !== null && Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

function sign(key: string, payload: string): string {
  return createHmac("sha256", key).update(`${CONTEXT}\n${payload}`).digest("base64url");
}

export interface StaffSessionClaims {
  userId: string;
  version: number;
  expiresAt: number; // unix seconds
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A signed session value, or null when no secret is configured. */
export function createStaffSession(userId: string, version: number, now = Date.now()): string | null {
  const key = secret();
  if (!key || !UUID.test(userId) || !Number.isInteger(version) || version < 1) return null;
  const expiresAt = Math.floor(now / 1000) + STAFF_SESSION_TTL_SECONDS;
  const payload = `${userId}.${version}.${expiresAt}`;
  return `${payload}.${sign(key, payload)}`;
}

/** The claims of a valid, unexpired session value; null otherwise. */
export function readStaffSession(value: string | undefined, now = Date.now()): StaffSessionClaims | null {
  const key = secret();
  if (!key || !value || value.length > 300) return null;
  const m = /^([0-9a-f-]{36})\.(\d{1,9})\.(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(value);
  if (!m || !UUID.test(m[1])) return null;
  const expiresAt = Number(m[3]);
  if (expiresAt <= Math.floor(now / 1000)) return null;
  const expected = Buffer.from(sign(key, `${m[1]}.${m[2]}.${m[3]}`));
  const given = Buffer.from(m[4]);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  return { userId: m[1], version: Number(m[2]), expiresAt };
}

export const staffCookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "strict" as const,
  path: "/",
  maxAge: STAFF_SESSION_TTL_SECONDS,
};
