import type { ReactNode } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";

/**
 * The archive is hidden: its figures (deaths, displaced, damage, timelines)
 * are not yet linked to the documents they come from, and DisasterPH shows
 * only sourced figures. Decision Q4 in docs/DISASTERPH_IMPLEMENTATION_PLAN.md.
 * Set ARCHIVE_PUBLISHED to true once every figure in src/data/archive-events.ts
 * cites its source document.
 */
const ARCHIVE_PUBLISHED: boolean = false;

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default function ArchiveLayout({ children }: { children: ReactNode }) {
  if (!ARCHIVE_PUBLISHED) notFound();
  return children;
}
