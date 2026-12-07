import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { StaffSignIn } from "@/components/staff/staff-sign-in";
import { staffFromCookie } from "@/lib/staff/access";
import { STAFF_COOKIE, staffSignInConfigured } from "@/lib/staff/session";

export const dynamic = "force-dynamic";

export default async function StaffSignInPage() {
  const configured = staffSignInConfigured() && Boolean(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
  if (configured && (await staffFromCookie((await cookies()).get(STAFF_COOKIE)?.value))) redirect("/staff");
  return (
    <StaffSignIn
      configured={configured}
      supabaseUrl={process.env.NEXT_PUBLIC_SUPABASE_URL ?? ""}
      anonKey={process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? ""}
    />
  );
}
