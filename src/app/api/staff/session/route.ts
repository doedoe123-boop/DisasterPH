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

// GET /api/staff/session — the signed-in staff member (name and role), or null.
export async function GET(request: NextRequest) {
  if (!staffSignInConfigured()) return json({ staff: null });
  const staff = await staffFromCookie(request.cookies.get(STAFF_COOKIE)?.value);
  return json({ staff: staff ? { displayName: staff.displayName, role: staff.role } : null });
}

// POST /api/staff/session — exchange a Supabase Auth access token (just signed
// in on /staff/sign-in) for a DisasterPH staff session. Admins must have
// signed in with their authenticator app too (aal2).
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

  // Verified claims from Supabase Auth (signature, expiry); never decoded unchecked.
  const { data, error } = await getSupabaseAdmin().auth.getClaims(token);
  const claims = data?.claims;
  if (error || !claims || typeof claims.sub !== "string" || claims.aud !== "authenticated") {
    return json({ error: "Sign-in could not be verified. Please sign in again." }, 401);
  }
  const userId = claims.sub;

  const { data: row, error: rowError } = await getSupabaseAdmin()
    .from("staff_members")
    .select("user_id, display_name, role, active, session_version")
    .eq("user_id", userId)
    .maybeSingle();
  if (rowError) return json({ error: "Sign-in is unavailable right now" }, 503);
  if (!row || row.active !== true || !isStaffRole(row.role)) {
    await writeAudit({ action: "staff.sign_in_refused", actorUserId: userId, details: { reason: row ? "inactive" : "not_staff" } }).catch(() => {});
    return json({ error: "This account does not have staff access." }, 403);
  }
  const staff: Staff = { userId: row.user_id, displayName: row.display_name, role: row.role };

  // Admins: authenticator app required (two-factor, aal2).
  if (staff.role === "admin" && claims.aal !== "aal2") return json({ error: "mfa_required" }, 403);

  const session = createStaffSession(staff.userId, row.session_version);
  if (!session) return json({ error: "Staff sign-in is not configured" }, 503);
  try {
    await writeAudit({ action: "staff.signed_in", actor: staff, details: { aal: claims.aal ?? null } });
  } catch {
    // No sign-in that the audit log does not record.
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
