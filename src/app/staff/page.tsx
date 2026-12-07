import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { StaffHome } from "@/components/staff/staff-home";
import { staffFromCookie } from "@/lib/staff/access";
import { STAFF_COOKIE, staffSignInConfigured } from "@/lib/staff/session";

export const dynamic = "force-dynamic";

// Checked here, on the server, on every request (not only in the browser).
export default async function StaffPage() {
  const staff = staffSignInConfigured() ? await staffFromCookie((await cookies()).get(STAFF_COOKIE)?.value) : null;
  if (!staff) redirect("/staff/sign-in");
  return <StaffHome displayName={staff.displayName} role={staff.role} />;
}
