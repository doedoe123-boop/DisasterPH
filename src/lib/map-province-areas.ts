/*
 * Province shapes for shading the areas a warning names (PAGASA rainfall
 * warnings and wind signals, PHIVOLCS tsunami areas). Built by
 * scripts/build-ph-provinces.mjs into public/map/ph-provinces.geojson:
 * feature id = province PSGC (Metro Manila: the NCR region code), matching
 * ProvinceMatch.psgcs from src/lib/geo/ph-provinces.ts.
 *
 * About 190 KB (about 60 KB compressed), so it is fetched only the first
 * time an area layer has something to draw, never on page load.
 */

export const PROVINCE_AREAS_URL = "/map/ph-provinces.geojson";

export interface ProvinceAreaProps {
  psgc: number;
  name: string;
  regionPsgc: number;
}

export type ProvinceAreas = GeoJSON.FeatureCollection<GeoJSON.MultiPolygon, ProvinceAreaProps>;

let pending: Promise<ProvinceAreas> | null = null;

/**
 * The province shapes, fetched once and shared by every caller. A failed
 * fetch is not remembered, so the next call tries again.
 */
export function loadProvinceAreas(fetcher: typeof fetch = fetch): Promise<ProvinceAreas> {
  if (!pending) {
    pending = fetcher(PROVINCE_AREAS_URL)
      .then((res) => {
        if (!res.ok) throw new Error(`province shapes: HTTP ${res.status}`);
        return res.json() as Promise<ProvinceAreas>;
      })
      .then((data) => {
        if (data?.type !== "FeatureCollection" || !Array.isArray(data.features)) {
          throw new Error("province shapes: not a FeatureCollection");
        }
        return data;
      })
      .catch((error: unknown) => {
        pending = null;
        throw error;
      });
  }
  return pending;
}

/** For tests: forget the cached shapes. */
export function resetProvinceAreasForTests(): void {
  pending = null;
}
