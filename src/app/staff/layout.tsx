import type { ReactNode } from "react";
import type { Metadata } from "next";

// The staff area is not for search engines or link previews.
export const metadata: Metadata = {
  title: "DisasterPH staff",
  robots: { index: false, follow: false },
};

export default function StaffLayout({ children }: { children: ReactNode }) {
  return <main className="mx-auto min-h-[100dvh] w-full max-w-xl px-4 py-10 text-[var(--text-primary)]">{children}</main>;
}
