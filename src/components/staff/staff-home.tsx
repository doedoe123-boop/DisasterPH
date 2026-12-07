"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { t } from "@/lib/i18n";
import { useLocale } from "@/hooks/useLocale";
import type { StaffRole } from "@/lib/staff/session";

/** The staff area's first page (F2 PR 1): who is signed in, and sign out. */
export function StaffHome({ displayName, role }: { displayName: string; role: StaffRole }) {
  const { locale } = useLocale();
  const copy = t(locale).staff;
  const [busy, setBusy] = useState(false);
  const router = useRouter();

  async function signOut() {
    setBusy(true);
    await fetch("/api/staff/session", { method: "DELETE" }).catch(() => {});
    router.replace("/staff/sign-in");
    router.refresh();
  }

  return (
    <section aria-labelledby="staff-title" className="space-y-6">
      <h1 id="staff-title" className="text-[22px] font-bold">
        {copy.title}
      </h1>
      <p className="text-[15px]">
        {copy.signedInAs.replace("{name}", displayName)} · <strong>{copy.roles[role]}</strong>
      </p>
      <div className="rounded-xl border border-overlay/10 bg-[var(--bg-panel)] p-4">
        <h2 className="mb-2 text-[13px] font-semibold uppercase tracking-[0.12em] text-[var(--text-dim)]">{copy.comingTitle}</h2>
        <ul className="list-disc space-y-1 pl-5 text-[14px] text-[var(--text-muted)]">
          <li>{copy.comingBriefs}</li>
          <li>{copy.comingReports}</li>
          <li>{copy.comingStaff}</li>
        </ul>
      </div>
      <button
        type="button"
        onClick={signOut}
        disabled={busy}
        className="inline-flex min-h-11 items-center rounded-lg border border-overlay/20 px-4 text-[14px] font-semibold transition hover:bg-overlay/8 disabled:opacity-60"
      >
        {copy.signOut}
      </button>
    </section>
  );
}
