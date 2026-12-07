# DisasterPH 2.0 --- MVP & Map Experience Handover

**Document type:** Product requirements and technical direction\
**Status:** Proposed --- for codebase assessment, not implementation
approval\
**Audience:** Claude Code / Senior Full-Stack Engineer\
**Project:** DisasterPH

------------------------------------------------------------------------

## 1. Purpose of this document

This document describes the proposed product direction and MVP scope for
DisasterPH. It is an assessment brief, not permission to immediately
rewrite the application.

The first task is to inspect the existing repository, compare the
current implementation against this direction, and report findings. Do
not modify code until the repository assessment has been delivered and
approved.

## 2. Product vision

**DisasterPH --- Community Disaster Intelligence Platform**

Transform fragmented disaster information into understandable,
geographically relevant, traceable, and actionable intelligence for
Filipino communities.

DisasterPH should help users answer:

1.  What is happening?
2.  Which communities or locations may be affected?
3.  What does the available information mean?
4.  What information and preparedness actions are relevant?

Primary users: - Barangay officials and BDRRMC personnel - Community
responders - Filipino households - General public

Product principle: information is not intelligence. DisasterPH should
help people interpret information while making its sources, freshness,
uncertainty, and verification status visible.

## 3. Existing product --- preserve before improving

The repository's README and existing implementation describe an
application built with:

-   Next.js 16 App Router
-   React 19
-   TypeScript
-   Tailwind CSS 4
-   MapLibre GL JS
-   Carto Dark Matter basemap
-   Existing PAGASA, PHIVOLCS, and NASA EONET ingestion
-   Incident normalization and in-memory TTL storage
-   Saved places and family monitoring
-   Proximity-based risk summaries
-   Official advisories and hazard-specific preparedness guidance
-   Community reporting and moderator-related routes
-   Push notification infrastructure
-   Archive and evacuation-centre-related pages
-   Supabase SQL migrations

These are reported capabilities, not assumptions that every feature is
complete, production-ready, or backed by persistent storage. Verify each
one in code.

Do not rebuild the application from scratch. Do not remove existing
features or replace core technologies without evidence and a documented
reason.

## 4. Proposed MVP

The MVP should demonstrate one complete workflow:

**Official advisory → AI-assisted analysis → geographic context → human
review → published community intelligence**

### 4.1 AI Situation Intelligence

Build a server-side intelligence module that can analyse official
advisories and relevant incident context.

Expected output:

``` ts
interface SituationBrief {
  id: string;
  title: string;
  overview: string;
  hazardType: string;
  affectedAreas: string[];
  recommendedActions: string[];
  uncertainties: string[];
  sources: {
    agency: string;
    url: string;
    publishedAt: string;
  }[];
  generatedAt: string;
  status: "draft" | "reviewed" | "published";
}
```

Requirements: - Extract only information supported by the source. -
Preserve source URLs, agency names, and publication timestamps. -
Identify uncertainty and missing information. - Validate model output
with a schema. - Keep provider credentials on the server. - Add rate
limits, cost controls, and caching. - Avoid reprocessing unchanged
source versions. - Treat scraped content as untrusted input. - Store
AI-generated briefs separately from original agency records.

AI must not invent official warnings, affected locations, evacuation
orders, casualty estimates, or unsupported emergency instructions.
Generated briefs should default to draft and require human review before
public publication.

### 4.2 Intelligence dashboard

Proposed route: `/intelligence`

Display: - Current situation overview - Latest situation briefs - Active
official advisories - Mentioned or potentially relevant areas - Source
references and timestamps - Recommended preparedness information -
Generation and review status

Users should be able to inspect the evidence behind a brief.

### 4.3 Geographic intelligence

Integrate situation briefs with the existing map.

Distinguish clearly between: - Locations explicitly named by an official
source - Official impact areas or hazard polygons, when available -
Geographically nearby incidents - Community-submitted observations -
Moderator-verified reports

Do not treat a simple distance radius as proof that a place is affected
or unsafe. Use hazard-appropriate geographic methods and explain
limitations.

### 4.4 Community reporting and human verification

Inspect and extend existing reporting and moderator functionality rather
than creating duplicates.

Expected capabilities: - Incident category and description - Location or
coordinates - Optional photo evidence - Submission timestamp - Pending /
under review / verified / rejected statuses - Moderator decision and
timestamp - Verification history and audit trail - Appropriate role and
organization-scoped authorization

Community reports must never automatically become official government
advisories.

### 4.5 Public safety experience

Improve existing preparedness guidance and saved-place functionality: -
Hazard-specific information - Filipino and English support where
available - Clear action prioritization - Links to official sources -
Clear distinction between general preparedness guidance and official
instructions

## 5. Map experience upgrade

### Objective

Turn the map from a basic incident visualization into an interactive,
GIS-oriented disaster intelligence experience.

**Do not assume MapLibre is the problem.** Separate the map renderer,
basemap/tile provider, geographic datasets, geocoding/search, and
geospatial services before recommending a migration.

### 5.1 Technology assessment

Evaluate:

1.  Existing MapLibre GL JS implementation with improved basemaps,
    layers, data loading, and interactions.
2.  ArcGIS Maps SDK for JavaScript.
3.  Mapbox GL JS.

Compare: - Capabilities relevant to DisasterPH - Licensing and
operational costs - Philippine coverage and data availability -
Performance - Integration complexity - Vendor dependence - Long-term
maintainability

Do not migrate the renderer unless a concrete advantage is demonstrated.

### 5.2 Target map experiences

**Explore** - Search region, province, city/municipality, barangay, and
address/place name where supported. - Show suggestions and handle
ambiguous names. - Navigate to selected locations. - Display selected
administrative context.

**Understand** - Switchable street, satellite, terrain/topographic,
dark, and light basemaps where licensed and technically available. -
Layer manager for available hazards and geographic datasets. - Display
each layer's source, update time, data type, and limitations.

**Investigate** - Select an incident and inspect title, hazard type,
severity, coordinates/location, agency, source URL, timestamps, related
advisories, nearby reports, and geographic context. - Use a side panel
on desktop and a bottom sheet on mobile.

**Assess** - Compare official affected areas with nearby incidents and
community observations. - Keep official, community-submitted, and
verified information visually distinct. - Do not infer exposure from
arbitrary proximity.

**Respond** - Show verified evacuation centres and relevant resources
only when reliable data exists. - Consider routing only when
road-network and hazard-closure data are sufficiently reliable. - Never
imply that a route is safe merely because a routing engine can calculate
it.

**Monitor** - Add date filters and a timeline for historical
exploration. - Clearly distinguish historical events from current
conditions.

### 5.3 Candidate map layers

Only implement layers backed by accessible, documented, sufficiently
reliable datasets: - Earthquakes - Tropical cyclones - Flood
observations or official flood information - Landslides - Volcanic
activity - Wildfires - Community reports - Administrative boundaries -
Verified evacuation centres - Satellite imagery - Available weather or
hazard overlays

Do not invent data availability. Report missing datasets and licensing
limitations.

### 5.4 Geospatial architecture

Inspect whether the current database supports spatial queries. If
Supabase PostgreSQL is configured, evaluate PostGIS before introducing
another database.

Potential capabilities: - Point-in-polygon queries - Administrative area
matching - Spatial filtering and aggregation - Incident proximity
queries - Spatial indexes

For larger datasets, assess viewport-aware loading, vector tiles, and
server-side spatial queries rather than repeatedly sending large GeoJSON
collections to the browser.

### 5.5 Map performance and UX

Evaluate: - Clustering at appropriate zoom levels - Viewport-aware data
loading - Static versus frequently updated layers - Vector tiles where
appropriate - Lazy loading of imagery and terrain - Avoiding unnecessary
React state updates during map movement - Cleanup of map listeners and
resources - Mobile performance and low-bandwidth behaviour -
Touch-friendly controls and accessible selected states

## 6. Data persistence and architecture

Inspect existing Supabase migrations, database configuration, and actual
runtime use before proposing schema changes.

Potential entities, only if not already represented: - advisories -
situation_briefs - situation_sources - community_reports -
report_verifications - organizations - organization_members -
audit_logs - evacuation_centers

Preserve original source identifiers and timestamps. Keep original
records, generated analysis, and human verification separate.

Investigate whether in-memory TTL storage and polling are reliable in
the actual deployment environment. If the application runs in serverless
instances, assess the risks of per-instance memory, cold starts,
duplicated polling, and non-durable scheduling. Recommend a durable
scheduled ingestion/worker design only if the audit confirms it is
needed.

Do not introduce Redis, microservices, or another database without a
demonstrated requirement.

## 7. Proposed information architecture

-   **Command Center:** situation overview, active advisories, critical
    incidents, source health
-   **Intelligence:** situation briefs, advisory interpretation, source
    evidence, incident relationships
-   **Live Map:** basemaps, hazard layers, geographic search, incident
    investigation
-   **Community Operations:** reports, verification, incident history,
    verified resources
-   **Public Safety:** saved places, preparedness guidance, checklists,
    emergency contacts

Use role-aware navigation and enforce authorization on the server.
Hiding a button in the UI is not authorization.

## 8. Suggested implementation phases

These are proposed phases. Reprioritize after the codebase audit.

1.  **Audit and foundation:** confirm existing capabilities,
    persistence, data-source reliability, security, and technical debt.
2.  **AI intelligence foundation:** structured advisory analysis, source
    attribution, caching, persistence, draft/review lifecycle.
3.  **Intelligence interface:** dashboard, brief detail, evidence, and
    map integration.
4.  **Map experience upgrade:** search, basemap evaluation, layer
    manager, administrative boundaries, investigation panel, mobile UX.
5.  **Community operations:** reporting, moderator workflow,
    organization permissions, audit history.
6.  **Quality and release:** tests, performance, security, deployment
    and documentation.

For a short hackathon, prioritize one complete, reliable
advisory-to-reviewed-brief workflow and a small demonstrable geographic
enhancement. Do not attempt to deliver the entire long-term platform.

## 9. Acceptance criteria

The MVP should not be called complete until: - Existing ingestion still
works. - Official advisory analysis produces schema-valid output. -
Generated claims have traceable source references. - Uncertainty and
freshness are visible. - Geographic context distinguishes named areas,
official impact data, nearby incidents, and community reports. - Human
review is required before public publication. - Community reports can be
submitted and reviewed if that workflow is included in the MVP. -
Existing saved-place and map functionality does not regress. - Critical
business logic has tests. - TypeScript checks, linting, production
build, and relevant tests pass. - Mobile usability has been checked. -
Known limitations are documented.

## 10. Required audit deliverables

Before implementation, create:

1.  `docs/DISASTERPH_AUDIT.md`
2.  `docs/DISASTERPH_IMPLEMENTATION_PLAN.md`
3.  `docs/DISASTERPH_MVP_GAP_ANALYSIS.md`
4.  `docs/DISASTERPH_MAP_ASSESSMENT.md`

The audit must identify actual files, components, routes, schemas, and
implementation evidence. Clearly label confirmed facts, assumptions, and
unknowns.

The implementation plan must prioritize work by impact, risk,
dependencies, and effort. Identify what should be reused, modified,
added, deferred, or removed---with reasons.

The map assessment must specifically explain whether the current
limitations come from the renderer, basemap provider, missing datasets,
geospatial services, current UI/UX, or performance implementation.

**Important:** This document expresses product direction. The repository
is the source of truth for what currently exists. Inspect first;
recommend second; implement only after approval.
