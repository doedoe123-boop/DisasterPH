# DisasterPH 2.0: implementation plan (proposed, for approval)

**Date:** 2026-12-07 · **Based on:** `docs/DISASTERPH_AUDIT.md`, `docs/DISASTERPH_MVP_GAP_ANALYSIS.md`, `docs/DISASTERPH_MAP_ASSESSMENT.md`
**Status:** proposal. Nothing here is started.

Estimates are for **one experienced developer** who knows this codebase, in working days, and are **rough** (±50%). Risk = the chance the step slips or causes regressions.

---

## 1. Where this plan disagrees with the handover

1. **Identity before AI review.**
   - The handover puts "AI intelligence" in phase 2 and "organisation permissions" in phase 5. But "human review before publication" needs a *named, accountable reviewer*, and today there is only one shared token (audit W1).
   - Without identities, "reviewed" means "someone who had the password clicked a button".
   - **Minimal roles must come before, or with, the review workflow.** Organisations (multi-tenant) can wait.
2. **Store advisories before analysing them.**
   - Briefs must cite a stable source version, and today agency text exists only in the latest snapshot (audit W2).
   - An `advisories` table (with a content hash) is the prerequisite for AI, for "don't reprocess unchanged versions", and for any timeline.
3. **AI should extract and select, not write.**
   - The product's existing rule is "official wording only, with source". PAGASA and PHIVOLCS advisories are short and already parsed into structured fields.
   - A free-text `overview` and `recommendedActions` from a model is the riskiest part of the proposal: plausible-sounding instructions not in the source.
   - Recommendation:
     - the model **classifies and extracts** (hazard, areas, levels, time window, what the agency says to do);
     - a **deterministic verifier** rejects anything not found in the source text;
     - "recommended actions" are **quotes from the advisory**, or entries from a **fixed, reviewed** DisasterPH guidance list, labelled as ours;
     - the overview is a short template filled from verified fields, optionally polished by the model, then checked again.
4. **Several MVP items lack data, not code.**
   - Evacuation centres, satellite imagery, official hazard polygons, routing and barangay-level impact all depend on datasets or licences that don't exist yet. They should be **deferred**, not built against fake or demo data.
5. **The AI feature conflicts with a standing project rule:** "No paid or key-gated services". A hosted model API is both. This needs an explicit decision (§6, Q1).

---

## 2. What to reuse, improve, add, defer, remove

| | Items |
|---|---|
| **Reuse as is** | Ingestion parsers and scheduler; snapshot and cron; source-freshness rules; incident model; event card and list; map layers and camera rules; saved places; alert centre and tsunami push; Telegram; i18n approach; `computed-values.md` convention |
| **Improve** | Rate limiting → durable (Supabase); moderation → identities and audit; `community_reports` statuses (+ `under_review`); README; EONET category default (audit W9); split `mapbox-map.tsx` and `i18n.ts` as they're touched; HTTP security headers; Vercel function region |
| **Add** | CI; in-repo integration tests with fixtures; `advisories` table; Supabase Auth plus roles; `audit_logs`; AI extraction module with a verifier; `situation_briefs` and `brief_sources`; `/intelligence`; reviewer queue; PSGC gazetteer search; municipal and barangay boundaries (PMTiles); community-report UI; PostGIS (with reports) |
| **Defer** | Organisations / multi-tenant; photo uploads; evacuation centres (until a verified data partner exists); satellite and terrain (until licences are confirmed); timeline (until history has built up); routing; vector tiles for events; Redis, queues, microservices |
| **Remove or rework** | `/shelters`: hide from navigation until data exists (it already shows "unavailable"). `/archive`: either cite the actual documents behind each figure or remove it; one entry (Marawi 2017) is armed conflict, not a natural hazard. `/api/advisories`: unused; replace with the new advisories API. Dead community-report props on the map (until step F6). |

---

## 3. Roadmap

```mermaid
flowchart TD
  F0[F0 Foundations: CI, tests, headers, durable rate limit, README] --> F1[F1 Advisory records + history]
  F0 --> F2[F2 Identity, roles, audit log]
  F1 --> F3[F3 AI extraction + verifier, draft briefs]
  F2 --> F3
  F3 --> F4[F4 /intelligence + review queue + map highlight]
  F0 --> F5[F5 Map explore: gazetteer search, boundaries]
  F2 --> F6[F6 Community reports UI + review + PostGIS]
  F5 --> F6
  F4 --> F7[F7 Release: perf, security review, docs]
  F6 --> F7
```

### F0. Foundations (do first)
- **Size and risk:** 4–6 days. Low risk.
- **Work:**
  - GitHub Actions running lint, `tsc --noEmit`, `npm test` and `build` on every PR.
  - Move the most valuable private integration checks into `tests/` with **fixtures** (parsers against saved agency pages; snapshot; cron auth; report routes). No live network in CI.
  - Durable rate limit: a Supabase table or RPC with a sliding window, keyed by a hashed IP.
  - Security headers: CSP, frame-ancestors, referrer policy, permissions policy. Test that map tiles, the worker and the PHIVOLCS image relay still load.
  - Refresh the README.
  - Fix the EONET default category.
  - Confirm the Supabase region, then pin the Vercel function region to match (`vercel.json`).
- **Why first:** every later step adds risk, and today nothing automatically catches a regression.

### F1. Advisory records and history
- **Size and risk:** 4–6 days. Medium risk (touches ingestion).
- **Work:**
  - Table `advisories`: `id`, `source`, `source_key` (agency product + number), `url`, `issued_at`, `fetched_at`, `content_hash`, `raw_text` (bounded), `parsed` jsonb, `first_seen_at`, `last_seen_at`, `superseded_by`.
  - The refresh cron writes a row **only when the hash changes**, so storage grows slowly.
  - Snapshot behaviour is unchanged; this is an append-only side table.
- **Unlocks:** AI input with stable citations; "skip unchanged"; timeline later; an audit of what we showed and when.
- **Watch:**
  - storage of PDF-derived text;
  - retention policy (e.g. 2 years);
  - a failure to write `advisories` must never block the snapshot.

### F2. Identity, roles, audit
- **Size and risk:** 6–9 days. Medium risk.
- **Work:**
  - Supabase Auth (email magic link; no passwords to manage) with table `profiles(user_id, display_name, role)`. Roles: `reviewer`, `moderator`, `admin`. **Single organisation for now.**
  - Server-side checks in every route.
  - `audit_logs(actor, action, target_type, target_id, before, after, at)` written by the server or by triggers.
  - Keep `ADMIN_TOKEN` only as break-glass to create the first admin, then disable it.
  - Moderation decisions record the real user.
- **Note:** this adds authenticated sessions to an app that has none. Re-run `/security-review` here (CLAUDE.md requires it for community-report changes).

### F3. AI extraction and draft briefs
- **Size and risk:** 7–10 days. **High risk** (correctness and trust).
- **Pipeline:** new `advisories` row → extraction → verifier → draft `situation_brief` → reviewer.
- **Model call:**
  - Server-side only, using the official Anthropic TypeScript SDK (`@anthropic-ai/sdk`).
  - Structured output through `output_config.format`, validated against a JSON schema.
  - Model: `claude-opus-5-5` at low effort by default. Cheaper models such as Haiku 5.5 are your call on cost (Q1).
  - The fixed instructions and schema form a stable prompt prefix, which allows prompt caching. Note that caching only applies above a minimum prefix size, so it may not engage for short prompts.
- **Input:** the stored advisory text and its parsed fields, wrapped as **untrusted data**. The instructions say text inside it is never an instruction.
- **Verifier (deterministic, our code):**
  - every `affectedAreas` entry maps to a PSGC name **present in the source text**;
  - every quoted action is a substring of the advisory;
  - hazard and level agree with the parser's fields;
  - every cited source is one of the input advisories.
  - Any failure → the brief is rejected (logged), never shown.
- **Uncertainties:** generated from rules (stale source, PDF-only bulletin, area not matched, level missing), plus model-flagged gaps that the verifier can tie to a missing field.
- **Cost controls:**
  - one call per *new* advisory version (hash);
  - daily call cap;
  - per-call max tokens;
  - kill switch env var;
  - log token usage.
- **Storage:**
  - `situation_briefs(status draft|reviewed|published|rejected, …)`;
  - `brief_sources(brief_id, advisory_id)`;
  - `brief_reviews(brief_id, reviewer, decision, note, at)`.
  - Stored apart from `advisories`.
- **Never:** auto-publish; invent locations, orders or casualty figures; use a brief in push or Telegram alerts (official text only).

### F4. Intelligence interface
- **Size and risk:** 5–7 days. Medium risk.
- **Work:**
  - `/intelligence` lists published briefs, with each brief's evidence: the advisory text, highlighted, plus the source link and time.
  - A reviewer queue for drafts: approve, edit within verified fields, reject.
  - Map: highlight the provinces a brief names, reusing the existing rainfall area layer.
  - Status and freshness badges.
  - EN and FIL UI strings; brief content in English plus the agency's original text.

### F5. Map: explore and boundaries
- **Size and risk:** 5–8 days. Low to medium risk.
- **Work:** PSGC gazetteer search (region to barangay); municipal and barangay PMTiles; per-layer "last updated"; record the PSGC version. Details in the map assessment §4.

### F6. Community operations
- **Size and risk:** 8–12 days. Medium to high risk (abuse, moderation load).
- **Work:**
  - Submission UI (phone first), the review queue, and statuses `pending | under_review | verified | rejected`.
  - `report_verifications` history.
  - Soft delete only.
  - PostGIS point column with a GiST index; "reports in this area" for reviewers.
  - On the map: verified reports styled clearly apart from official data; pending reports visible only to reviewers.
- **Reporter name:** make it optional; add a retention policy.
- **Photos: defer.** They need storage limits, EXIF stripping, harmful-content review and a retention policy; add them as their own step later.

### F7. Release
- **Size and risk:** 3–5 days.
- **Work:** performance pass on low-end phones; full `/security-review`; accessibility check; documentation (known limitations); load test of cron and API on the target plan.

**Total:** about 42–63 working days for F0–F7. **Hackathon slice:** F0 (CI only) + F1 + F3 + a minimal F4, using the existing moderator session as the single reviewer and labelling that as a known limitation. That's about **15–20 days**.

---

## 4. Dependencies and order

- F0 before everything: CI.
- F1 → F3 (input) → F4.
- F2 → F3's review step, and F2 → F6.
- F5 can run in parallel with F1–F3.
- F6 needs F2 (roles), and F5 for barangay matching.

## 5. Risks that could stop deployment

| Risk | Mitigation |
|---|---|
| Model output states something an agency did not say | Extract-and-verify design; review required; never used in alerts |
| Paid API conflicts with the project rule; ongoing cost on a no-budget project | Decide Q1; daily cap; kill switch; one call per new version only |
| Vercel Hobby terms (non-commercial) and limits for an LGU or organisation deployment | Confirm the intended use; budget for Pro if needed |
| Agency site changes or WAF blocks | Already fails visibly; F0 fixtures detect parser breakage early |
| Reviewer capacity (briefs and reports need people) | Keep the brief volume small (new advisory versions only); queue age shown |
| Abuse of public reports | Durable rate limits; review before display; no photos at first |
| Filipino text unreviewed | Native review before public launch of new screens |

## 6. Decisions needed (see the final report)

1. **Q1:** allow a paid, key-gated model API (an exception to the rule)? Which budget, and which model tier?
2. **Q2:** hackathon slice or full roadmap?
3. **Q3:** who are the reviewers and moderators (your team, barangay staff, partner organisations)? This decides whether organisations are needed.
4. **Q4:** `/shelters` and `/archive`: hide, rework or remove?
5. **Q5:** photo evidence in the MVP? (Recommendation: no.)
6. **Q6:** the Supabase region, so the function region can be pinned.
7. **Q7:** licence checks for satellite imagery, terrain and NOAH / GeoRiskPH layers: worth pursuing?

---

## 7. Decisions (2026-12-07)

- **Q1 Paid AI API:** allowed as an exception, on these conditions:
  - The app works exactly as today without AI: no key, cap reached, kill switch on, or the checker rejects everything.
  - A monthly spend cap as well as the daily call cap.
  - Start with Haiku and track the checker's rejection rate. Move up a tier only if rejections are high.
  - Never used in push or Telegram.
- **Q2 Scope:** F0 now. Hackathon slice or full plan to be chosen after F0.
- **Q3 Reviewers:** the project team only. There are no organisations, so F2 is one organisation with roles.
- **Q4:**
  - `/shelters` is hidden from navigation until verified data exists.
  - Archive: remove Marawi 2017 and link each figure to its source document; if that is too much, hide `/archive` too. Done in F0.
- **Q5 Photos:** no.
- **Q6 Supabase region:** to be confirmed. `vercel.json` is prepared so pinning the function region is a one-line change; it is not pinned yet.
- **Q7 Licences:** a short written summary of the terms for NOAH and GeoRiskPH hazard layers, with nothing built. Satellite imagery is skipped for now.
- **Review labelling:** a brief reviewed through the shared moderator login is never shown to the public as "reviewed". It is shown only to signed-in reviewers, or labelled "AI draft, check the source", until F2 adds named reviewers.
- **Open:** Vercel Hobby is non-commercial. Whether this is a personal or a company project is to be confirmed; it does not block F0.
