import { ExternalLink, TriangleAlert } from "lucide-react";
import type { Incident } from "@/types/incident";
import { t, type Locale } from "@/lib/i18n";
import { formatDateTime } from "@/lib/incidents";

/*
 * A PHIVOLCS volcano advisory newer than the daily bulletin (e.g. "LAHAR
 * ADVISORY FOR MAYON VOLCANO ..."), shown in PHIVOLCS's own words with its
 * issue time and a link. Plain text only (React escapes it).
 */

function lines(value: unknown): string[] {
  return typeof value === "string" ? value.split("\n").map((s) => s.trim()).filter(Boolean) : [];
}

/** Only https links on PHIVOLCS hosts. */
function phivolcsLink(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && /(^|\.)phivolcs\.dost\.gov\.ph$/.test(url.hostname) ? url.toString() : null;
  } catch {
    return null;
  }
}

/** `full`: every paragraph (detail page); otherwise the first one (card). */
export function VolcanoAdvisoryBox({ incident, locale, full = false }: { incident: Incident; locale: Locale; full?: boolean }) {
  const m = incident.metadata;
  if (incident.event_type !== "volcano" || typeof m.advisory_title !== "string" || !m.advisory_title) return null;
  const copy = t(locale).common.card;
  const paragraphs = lines(m.advisory_text);
  const shown = full ? paragraphs : paragraphs.slice(0, 1);
  const link = phivolcsLink(m.advisory_url);
  return (
    <div className="volcano-advisory mt-3 rounded-lg border border-amber-400/50 bg-amber-400/12 p-2.5 text-[12.5px] leading-5">
      <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider opacity-80" suppressHydrationWarning>
        <TriangleAlert aria-hidden className="h-3.5 w-3.5 shrink-0" />
        {copy.volcanoAdvisory}
        {typeof m.advisory_issued_at === "string" ? ` · ${copy.tsunamiIssued.replace("{time}", formatDateTime(m.advisory_issued_at, locale))}` : ""}
      </p>
      <p className="mt-0.5 font-bold">{m.advisory_title}</p>
      {shown.map((p) => (
        <p key={p} className="mt-1">{p}</p>
      ))}
      {link && (
        <a className="mt-1 inline-flex min-h-11 items-center gap-1.5 font-semibold underline" href={link} target="_blank" rel="noopener noreferrer">
          <ExternalLink aria-hidden className="h-4 w-4" />
          {copy.volcanoAdvisoryRead}
        </a>
      )}
    </div>
  );
}
