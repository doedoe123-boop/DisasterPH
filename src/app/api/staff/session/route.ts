import { NextResponse, type NextRequest } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase";
import { checkRateLimit, clientIp } from "@/lib/rate-limit";
import { readJsonWithLimit } from "@/lib/read-limited-body";
import { sameOrigin, staffFromCookie, writeAudit, type Staff } from "@/lib/staff/access";
import {
  createStaffSession,
  isStaffRole,
  STAFF_COOKIE,
  staffCookieOptions,
  staffSignInConfigured,
} from "@/lib/staff/session";

export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store" };
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: noStore });

/** A Supabase token older than this is not exchanged (sign in again). */
const MAX_TOKEN_AGE_SECONDS = 10 * 60;

// GET /api/staff/session — the signed-in staff member (name and role), or null.
export async function GET(request: NextRequest) {
  if (!staffSignInConfigured()) return json({ staff: null });
  const staff = await staffFromCookie(request.cookies.get(STAFF_COOKIE)?.value);
  return json({ staff: staff ? { displayName: staff.displayName, role: staff.role } : null });
}

type Claims = { sub?: unknown; aud?: unknown; role?: unknown; is_anonymous?: unknown; aal?: unknown; iat?: unknown; amr?: unknown };

/** Whether the token's authentication methods include an authenticator-app (TOTP) code. */
function usedTotp(amr: unknown): boolean {
  if (!Array.isArray(amr)) return false;
  return amr.some((m) => m === "totp" || (typeof m === "object" && m !== null && (m as { method?: unknown }).method === "totp"));
}

// POST /api/staff/session — exchange a Supabase Auth access token (just signed
// in on /staff/sign-in) for a DisasterPH staff session.
export async function POST(request: NextRequest) {
  if (!sameOrigin(request)) return json({ error: "Cross-origin request rejected" }, 403);
  const rl = await checkRateLimit("staff-sign-in", clientIp(request), { maxRequests: 10, windowMs: 15 * 60 * 1000 });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many attempts. Please try again later." },
      { status: 429, headers: { ...noStore, "Retry-After": String(Math.ceil(rl.retryAfterMs / 1000)) } },
    );
  }
  if (!staffSignInConfigured()) return json({ error: "Staff sign-in is not configured" }, 503);

  const body = await readJsonWithLimit(request, 8192);
  const token = body.ok && typeof body.value === "object" && body.value !== null ? (body.value as { accessToken?: unknown }).accessToken : undefined;
  if (typeof token !== "string" || token.length < 20 || token.length > 4096) return json({ error: "Sign-in token missing" }, 400);

  const refused = () => json({ error: "Sign-in could not be verified. Please sign in again." }, 401);
  const admin = getSupabaseAdmin();

  // 1. Verified claims (signature, expiry); a signed-in, non-anonymous user, recently.
  let claims: Claims | undefined;
  try {
    const { data, error } = await admin.auth.getClaims(token);
    if (error) return refused();
    claims = data?.claims as Claims | undefined;
  } catch {
    return refused();
  }
  if (!claims || typeof claims.sub !== "string" || claims.aud !== "authenticated" || claims.role !== "authenticated" || claims.is_anonymous === true) {
    return refused();
  }
  const iat = Number(claims.iat);
  if (!Number.isFinite(iat) || Date.now() / 1000 - iat > MAX_TOKEN_AGE_SECONDS) return refused();
  const userId = claims.sub;

  // 2. The Supabase session behind the token still exists (not signed out).
  try {
    const { data, error } = await admin.auth.getUser(token);
    if (error || data?.user?.id !== userId) return refused();
  } catch {
    return refused();
  }

  // 3. Active DisasterPH staff.
  const { data: row, error: rowError } = await admin
    .from("staff_members")
    .select("user_id, display_name, role, active, session_version, mfa_factor_id")
    .eq("user_id", userId)
    .maybeSingle();
  if (rowError) return json({ error: "Sign-in is unavailable right now" }, 503);
  if (!row || row.active !== true || !isStaffRole(row.role)) {
    // The Supabase user id goes in target_id (no foreign key): it must never block deleting that user.
    await writeAudit({ action: "staff.sign_in_refused", targetType: "auth_user", targetId: userId, details: { reason: row ? "inactive" : "not_staff" } }).catch(() => {});
    return json({ error: "This account does not have staff access." }, 403);
  }
  const staff: Staff = { userId: row.user_id, displayName: row.display_name, role: row.role };

  // 4. Admins: a code from the one authenticator approved for them.
  if (staff.role === "admin") {
    if (claims.aal !== "aal2" || !usedTotp(claims.amr)) return json({ error: "mfa_required" }, 403);
    let verified: { id: string; factor_type: string }[];
    try {
      const { data, error } = await admin.auth.admin.mfa.listFactors({ userId });
      if (error) return json({ error: "Sign-in is unavailable right now" }, 503);
      verified = (data?.factors ?? []).filter((f) => f.status === "verified").map((f) => ({ id: f.id, factor_type: f.factor_type }));
    } catch {
      return json({ error: "Sign-in is unavailable right now" }, 503);
    }
    const pinned = typeof row.mfa_factor_id === "string" ? row.mfa_factor_id : null;
    if (!pinned) {
      // First set-up: recorded, and not usable until approved (docs/operations/staff-sign-in.md).
      const totp = verified.find((f) => f.factor_type === "totp");
      if (totp) await writeAudit({ action: "staff.mfa_enrolled", actor: staff, targetType: "mfa_factor", targetId: totp.id }).catch(() => {});
      return json({ error: "mfa_pending_approval" }, 403);
    }
    if (verified.length !== 1 || verified[0].id !== pinned || verified[0].factor_type !== "totp") {
      await writeAudit({ action: "staff.sign_in_refused", targetType: "auth_user", targetId: userId, details: { reason: "mfa_factor_not_approved" } }).catch(() => {});
      return json({ error: "mfa_pending_approval" }, 403);
    }
  }

  // 5. The session, only once the audit log has it.
  const session = createStaffSession(staff.userId, row.session_version);
  if (!session) return json({ error: "Staff sign-in is not configured" }, 503);
  try {
    await writeAudit({ action: "staff.signed_in", actor: staff, details: { aal: claims.aal ?? null } });
  } catch {
    return json({ error: "Sign-in is unavailable right now" }, 503);
  }
  const response = json({ staff: { displayName: staff.displayName, role: staff.role } });
  response.cookies.set(STAFF_COOKIE, session, staffCookieOptions);
  return response;
}

// DELETE /api/staff/session — sign out of DisasterPH on this browser.
export async function DELETE(request: NextRequest) {
  if (!sameOrigin(request)) return json({ error: "Cross-origin request rejected" }, 403);
  const staff = staffSignInConfigured() ? await staffFromCookie(request.cookies.get(STAFF_COOKIE)?.value) : null;
  if (staff) await writeAudit({ action: "staff.signed_out", actor: staff }).catch(() => {});
  const response = json({ staff: null });
  response.cookies.set(STAFF_COOKIE, "", { ...staffCookieOptions, maxAge: 0 });
  return response;
}
