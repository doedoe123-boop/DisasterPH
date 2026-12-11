import { getSupabaseAdmin } from "@/lib/supabase";
import { hasRole, isStaffRole, readStaffSession, STAFF_COOKIE, type StaffRole } from "@/lib/staff/session";

/**
 * Staff access layer (F2). Server-only. The one place that decides who a
 * staff request comes from: the signed session cookie, then the person's row
 * in staff_members, read on every request (no role is trusted from the
 * cookie). Pages and route handlers call this themselves; nothing relies on
 * a proxy or on what the browser shows.
 */

export interface Staff {
  userId: string;
  displayName: string;
  role: StaffRole;
}

/** The active staff member a session cookie belongs to, or null. */
export async function staffFromCookie(value: string | undefined): Promise<Staff | null> {
  const claims = readStaffSession(value);
  if (!claims) return null;
  const { data, error } = await getSupabaseAdmin()
    .from("staff_members")
    .select("user_id, display_name, role, active, session_version")
    .eq("user_id", claims.userId)
    .maybeSingle();
  if (error || !data) return null;
  if (data.active !== true || data.session_version !== claims.version || !isStaffRole(data.role)) return null;
  return { userId: data.user_id, displayName: data.display_name, role: data.role };
}

/**
 * Reject cross-site state-changing requests: browsers send Origin on
 * cross-origin POST/PATCH/DELETE; same-origin requests omit it or match.
 */
export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  try {
    return new URL(origin).host === request.headers.get("host");
  } catch {
    return false;
  }
}

function cookieFrom(request: Request): string | undefined {
  const header = request.headers.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === STAFF_COOKIE) return rest.join("=");
  }
  return undefined;
}

export type StaffCheck = { ok: true; staff: Staff } | { ok: false; status: 401 | 403; error: string };

/** For route handlers: the signed-in staff member, if their role is at least `role`. */
export async function requireStaff(request: Request, role: StaffRole, { mutation = false } = {}): Promise<StaffCheck> {
  if (mutation && !sameOrigin(request)) return { ok: false, status: 403, error: "Cross-origin request rejected" };
  const staff = await staffFromCookie(cookieFrom(request));
  if (!staff) return { ok: false, status: 401, error: "Sign in required" };
  if (!hasRole(staff.role, role)) return { ok: false, status: 403, error: "Not allowed for your role" };
  return { ok: true, staff };
}

export type AuditAction =
  | "staff.signed_in"
  | "staff.signed_out"
  | "staff.sign_in_refused"
  | "staff.mfa_enrolled"
  | "staff.mfa_approved"
  | "staff.invited"
  | "staff.role_changed"
  | "staff.deactivated"
  | "staff.reactivated"
  | "staff.sessions_ended"
  | "report.approved"
  | "report.rejected"
  | "report.deleted"
  | "brief.reviewed"
  | "brief.published"
  | "brief.rejected";

export interface AuditEntry {
  action: AuditAction;
  actor?: Staff | null;
  /** When there is no staff member yet (e.g. a refused sign-in): the Supabase user id. */
  actorUserId?: string | null;
  targetType?: string;
  targetId?: string;
  details?: Record<string, unknown>;
}

/** Append to audit_log. Throws if it cannot be written: callers refuse the action then. */
export async function writeAudit(entry: AuditEntry): Promise<void> {
  const { error } = await getSupabaseAdmin()
    .from("audit_log")
    .insert({
      actor_user_id: entry.actor?.userId ?? entry.actorUserId ?? null,
      actor_name: entry.actor?.displayName ?? null,
      actor_role: entry.actor?.role ?? null,
      action: entry.action,
      target_type: entry.targetType ?? null,
      target_id: entry.targetId ?? null,
      details: entry.details ?? {},
    });
  if (error) throw new Error(`audit log not written: ${error.message}`);
}
