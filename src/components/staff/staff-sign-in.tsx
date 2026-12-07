"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { t } from "@/lib/i18n";
import { useLocale } from "@/hooks/useLocale";

/**
 * Staff sign-in (F2, design B). Supabase Auth runs in this page only:
 * 1. a magic link (invite-only: no account is created for unknown emails);
 * 2. for admins, the authenticator app (TOTP): set up once, then a code;
 * 3. the Supabase access token is exchanged once for DisasterPH's own staff
 *    session (POST /api/staff/session, an HttpOnly cookie), and this page
 *    signs out of Supabase so no Supabase session stays in the browser.
 */

type Step =
  | { kind: "email" }
  | { kind: "sent" }
  | { kind: "checking" }
  | { kind: "mfa"; factorId: string; enroll?: { qr: string; secret: string } }
  | { kind: "message"; text: string };

const STORAGE_KEY = "disasterph-staff-auth";
const BUTTON =
  "inline-flex min-h-11 items-center justify-center rounded-lg bg-orange-500 px-4 text-[14px] font-semibold text-black transition hover:bg-orange-400 disabled:opacity-60";
const INPUT =
  "min-h-11 w-full rounded-lg border border-overlay/20 bg-[var(--bg-panel)] px-3 text-[15px] text-[var(--text-primary)]";

export function StaffSignIn({ configured, supabaseUrl, anonKey }: { configured: boolean; supabaseUrl: string; anonKey: string }) {
  const { locale } = useLocale();
  const copy = t(locale).staff;
  const client: SupabaseClient | null = useMemo(
    () =>
      configured
        ? createClient(supabaseUrl, anonKey, {
            auth: { flowType: "pkce", storageKey: STORAGE_KEY, persistSession: true, detectSessionInUrl: true, autoRefreshToken: false },
          })
        : null,
    [configured, supabaseUrl, anonKey],
  );
  const [step, setStep] = useState<Step>(() => (typeof window !== "undefined" && /[?&]code=/.test(window.location.search) ? { kind: "checking" } : { kind: "email" }));
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const router = useRouter();

  /** Exchange the Supabase session for a DisasterPH staff session. */
  async function exchange(sb: SupabaseClient) {
    const { data } = await sb.auth.getSession();
    const accessToken = data.session?.access_token;
    if (!accessToken) {
      setStep({ kind: "email" });
      return;
    }
    const res = await fetch("/api/staff/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ accessToken }),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    if (res.ok) {
      await sb.auth.signOut({ scope: "local" });
      router.replace("/staff");
      router.refresh();
      return;
    }
    if (res.status === 403 && body.error === "mfa_required") {
      await startMfa(sb);
      return;
    }
    await sb.auth.signOut({ scope: "local" });
    setStep({
      kind: "message",
      text: body.error === "mfa_pending_approval" ? copy.mfaPending : res.status === 403 ? copy.notStaff : copy.failed,
    });
  }

  /** Leave the authenticator step: end the Supabase session in this browser. */
  async function cancel() {
    if (client) await client.auth.signOut({ scope: "local" }).catch(() => {});
    setCode("");
    setStep({ kind: "email" });
  }

  // Leaving the page mid-way (authenticator step not finished): no Supabase session stays behind.
  useEffect(() => {
    if (!client || step.kind !== "mfa") return;
    const leave = () => {
      void client.auth.signOut({ scope: "local" });
    };
    window.addEventListener("pagehide", leave);
    return () => window.removeEventListener("pagehide", leave);
  }, [client, step.kind]);

  /** Admins: a code from the authenticator app; set one up first if there is none. */
  async function startMfa(sb: SupabaseClient) {
    const { data } = await sb.auth.mfa.listFactors();
    const verified = data?.totp?.[0];
    if (verified) {
      setStep({ kind: "mfa", factorId: verified.id });
      return;
    }
    // Drop unfinished set-ups from earlier attempts, then start a new one.
    for (const f of data?.all ?? []) if (f.status === "unverified") await sb.auth.mfa.unenroll({ factorId: f.id });
    const { data: enrolled, error } = await sb.auth.mfa.enroll({ factorType: "totp", friendlyName: `DisasterPH ${new Date().toISOString().slice(0, 10)}` });
    if (error || !enrolled) {
      setStep({ kind: "message", text: copy.failed });
      return;
    }
    setStep({ kind: "mfa", factorId: enrolled.id, enroll: { qr: enrolled.totp.qr_code, secret: enrolled.totp.secret } });
  }

  // Back from the magic link (?code=…): supabase-js completes the sign-in; then exchange.
  useEffect(() => {
    if (!client || step.kind !== "checking") return;
    let cancelled = false;
    (async () => {
      await client.auth.getSession();
      window.history.replaceState(null, "", "/staff/sign-in");
      if (!cancelled) await exchange(client);
    })().catch(() => setStep({ kind: "message", text: copy.failed }));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once for the returning link
  }, [client]);

  async function sendLink(e: FormEvent) {
    e.preventDefault();
    if (!client || busy) return;
    setBusy(true);
    // The same message whatever the answer, so the page does not reveal who is staff.
    await client.auth
      .signInWithOtp({ email: email.trim(), options: { shouldCreateUser: false, emailRedirectTo: `${window.location.origin}/staff/sign-in` } })
      .catch(() => {});
    setBusy(false);
    setStep({ kind: "sent" });
  }

  async function verifyCode(e: FormEvent) {
    e.preventDefault();
    if (!client || busy || step.kind !== "mfa") return;
    setBusy(true);
    const { error } = await client.auth.mfa.challengeAndVerify({ factorId: step.factorId, code: code.trim() });
    setBusy(false);
    if (error) {
      setCode("");
      setStep({ ...step });
      return;
    }
    await client.auth.refreshSession();
    await exchange(client);
  }

  return (
    <section aria-labelledby="staff-sign-in-title" className="space-y-5">
      <h1 id="staff-sign-in-title" className="text-[22px] font-bold">
        {copy.signInTitle}
      </h1>
      {!configured ? (
        <p role="status">{copy.notConfigured}</p>
      ) : step.kind === "email" ? (
        <form onSubmit={sendLink} className="space-y-4">
          <p className="text-[14px] leading-6 text-[var(--text-muted)]">{copy.signInIntro}</p>
          <label className="block space-y-1.5">
            <span className="text-[13px] font-semibold">{copy.emailLabel}</span>
            <input className={INPUT} type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <button className={BUTTON} type="submit" disabled={busy}>
            {busy ? copy.sending : copy.sendLink}
          </button>
        </form>
      ) : step.kind === "sent" ? (
        <p role="status" className="text-[14px] leading-6">
          {copy.linkSent}
        </p>
      ) : step.kind === "checking" ? (
        <p role="status">{copy.checking}</p>
      ) : step.kind === "mfa" ? (
        <form onSubmit={verifyCode} className="space-y-4">
          <h2 className="text-[16px] font-semibold">{copy.mfaTitle}</h2>
          <p className="text-[14px] leading-6 text-[var(--text-muted)]">{step.enroll ? copy.mfaEnrollIntro : copy.mfaChallengeIntro}</p>
          {step.enroll && (
            <div className="space-y-2">
              {/* The QR code is an SVG image from Supabase (a data: URL). */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={step.enroll.qr} alt="" width={180} height={180} className="rounded-lg bg-white p-2" />
              <p className="break-all text-[13px]">
                {copy.mfaKey}: <code>{step.enroll.secret}</code>
              </p>
            </div>
          )}
          <label className="block space-y-1.5">
            <span className="text-[13px] font-semibold">{copy.mfaCodeLabel}</span>
            <input className={INPUT} inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required value={code} onChange={(e) => setCode(e.target.value)} />
          </label>
          <button className={BUTTON} type="submit" disabled={busy}>
            {copy.verify}
          </button>{" "}
          <button
            type="button"
            onClick={cancel}
            className="inline-flex min-h-11 items-center rounded-lg border border-overlay/20 px-4 text-[14px] font-semibold transition hover:bg-overlay/8"
          >
            {copy.cancel}
          </button>
        </form>
      ) : (
        <p role="status">{step.text}</p>
      )}
    </section>
  );
}
