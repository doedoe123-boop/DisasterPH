# DisasterPH 2.0 — decisions on the audit (7 Dec 2026)

Responds to the audit at `32595d0` (`docs/DISASTERPH_AUDIT.md`, `DISASTERPH_IMPLEMENTATION_PLAN.md`, `DISASTERPH_MVP_GAP_ANALYSIS.md`, `DISASTERPH_MAP_ASSESSMENT.md`).

Agreed with the audit:
- Keep MapLibre and OpenFreeMap.
- F0 foundations first.
- Store advisories before adding AI.
- The AI picks out facts and every one is checked against the source text; it never writes its own advice.

| # | Question | Decision |
|---|---|---|
| Q1 | Paid AI API | Allowed as an exception to the "no paid or key-gated services" rule. Conditions: the app works exactly as today without AI (no key, cap reached, kill switch on, or the checker rejects everything); a monthly spending cap as well as the daily call cap; start with Haiku and track the checker's rejection rate, moving up a tier only if it's high; never used in push or Telegram. |
| Q2 | Scope | F0 now. Choose the hackathon slice or the full plan after F0. |
| Q3 | Reviewers | Nelson's team only. No organisations, so F2 is a single organisation with roles. |
| Q4 | `/shelters`, `/archive` | Hide Shelters from navigation until verified data exists. Archive: remove Marawi 2017 (armed conflict, not a natural hazard), and link each figure to its source document, or hide the archive too. |
| Q5 | Photos in the MVP | No. |
| Q6 | Supabase region | **Open (Nelson to check: Supabase → Project Settings → General).** If it's Singapore (`ap-southeast-1`), pin Vercel functions to `sin1`. |
| Q7 | Licence checks | Yes for NOAH and GeoRiskPH hazard layers; terms only, nothing built. Satellite imagery deferred. |

Extra rules:
- A brief reviewed through the shared moderator login is never shown to the public as "reviewed". It's visible only to signed-in reviewers, or labelled "AI draft, check the source", until F2 adds named reviewers.
- **Open (Nelson):** is DisasterPH a personal project or a Trustera project? Vercel Hobby is for non-commercial use only. The answer decides Hobby vs Pro and affects the region pin.
