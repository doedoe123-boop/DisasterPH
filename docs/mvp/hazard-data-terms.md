# Hazard layer data terms: UP NOAH and GeoRiskPH

**Checked:** 2026-12-07 · **Status:** research only, nothing built.

**Decision:** don't use either source until UP NOAH confirms its licence in writing. GeoRiskPH data needs a written agreement or must come from the agencies that own it.

## UP NOAH (flood, landslide, storm surge hazard maps)

- **Licence:** a search summary of NOAH's site, and a third-party mirror of the dataset (data.bettergov.ph, Hugging Face), say the maps are published under the **Open Data Commons Open Database License (ODbL)**.
- **What ODbL would require:**
  - Attribution to "Project NOAH and its contributors".
  - Anything built from the data and shared (a changed or derived database) must use the same licence.
- **Map types listed:** floods for a 100-year rain return; shallow and structurally-controlled landslides; 5-metre storm surge.
- **Disclaimer:** the beta website says the UP System, UP Resilience Institute and UP NOAH Center accept no liability for damage or loss from using it.
- **Not confirmed from NOAH itself.** noah.up.edu.ph renders with JavaScript, so an automated read got only the page title. The licence name, attribution wording and download terms need confirming in a browser and **in writing from UP NOAH** before any use.

## GeoRiskPH / HazardHunterPH (DOST-PHIVOLCS)

- **Rights:** the terms of use reserve all intellectual property rights. They allow viewing and printing pages **for your own personal use** only.
- **Forbidden:**
  - republishing, reproducing, duplicating or copying material;
  - selling, renting or sub-licensing it;
  - redistributing content, unless it is specifically made for redistribution.
- **Framing** the site (an iframe, or anything that changes how it looks) needs prior written permission.
- **Linking:**
  - Pre-approved for government agencies, search engines and news organisations.
  - Others must ask first (georiskph@gmail.com).
  - The logo may not be used without a trademark licence agreement.
- **Data access:**
  - There is no published API and no data licence.
  - The FAQ (dated 2019) says users may print reports or take screenshots, and should request vector files directly from the agencies that own the data.
  - Real-time data is available only from agencies that have signed an agreement with GeoRiskPH.
- **Warranty:** the site makes no claim of completeness, accuracy or availability.

## What this means for DisasterPH

- **NOAH:** possibly usable with attribution, and with derived data shared under the same licence, but **only after written confirmation**.
- **GeoRiskPH:** not reusable, and not embeddable in a frame. A plain link would need approval, since DisasterPH is not a government, search or news site. Any hazard data must come from the owning agencies (PHIVOLCS, PAGASA, MGB) under their own terms, or under a written agreement.

## Sources

- https://noah.up.edu.ph/know-your-hazards
- https://data.bettergov.ph/datasets/22
- https://huggingface.co/datasets/bettergovph/project-noah-hazard-maps
- https://hazardhunter.georisk.gov.ph/terms-of-use
- https://hazardhunter.georisk.gov.ph/faqs
