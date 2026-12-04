import { t, type Locale } from "@/lib/i18n";
import { locateRegion } from "@/lib/geo/ph-regions";
import { intensityGroups } from "@/lib/quake-intensity";
import type { Incident } from "@/types/incident";

/**
 * Earthquake wording that depends on the PHIVOLCS bulletin and where the
 * quake was (QA #11). Nothing here estimates shaking: only PHIVOLCS's own
 * expectations and reported or measured intensities are used.
 */

/** Offshore quakes closer than this to land count as "near the coast". */
export const NEAR_COAST_KM = 50;

/** Reported or instrumental intensity at or above this (PEIS V, "Strong")
 *  means shaking was felt widely enough for the felt-shaking advice. */
export const FELT_ADVICE_INTENSITY = 5;

/** PHIVOLCS's damage and aftershock expectations as one plain sentence, or
 *  null when the bulletin states neither. */
export function quakeExpectation(metadata: Record<string, unknown>, locale: Locale): string | null {
  const c = t(locale).common.card;
  const dmg = typeof metadata.eq_expecting_damage === "boolean" ? metadata.eq_expecting_damage : null;
  const aft = typeof metadata.eq_expecting_aftershocks === "boolean" ? metadata.eq_expecting_aftershocks : null;
  if (dmg !== null && aft !== null) {
    if (dmg && aft) return c.expectBoth;
    if (!dmg && !aft) return c.expectNeither;
    return dmg ? c.expectDamageNotAftershocks : c.expectAftershocksNotDamage;
  }
  if (dmg !== null) return dmg ? c.expectDamage : c.expectNoDamage;
  if (aft !== null) return aft ? c.expectAftershocks : c.expectNoAftershocks;
  return null;
}

/** Highest reported or instrumental intensity in the bulletin (0 if none). */
function topIntensity(metadata: Record<string, unknown>): number {
  const levels = [...intensityGroups(metadata.eq_reported_intensities), ...intensityGroups(metadata.eq_instrumental_intensities)].map((g) => g.level);
  return levels.length ? Math.max(...levels) : 0;
}

export type QuakeSetting = { kind: "felt" } | { kind: "offshore"; distanceKm: number | null };

/**
 * Whether "check your home, stay away from glass" fits: the quake is on land
 * or near the coast, PHIVOLCS expects damage, or shaking was reported or
 * measured at Intensity V or more. Otherwise it is an offshore quake, with
 * the distance to the nearest land when known.
 */
export function quakeSetting(incident: Incident): QuakeSetting {
  const m = incident.metadata;
  if (m.eq_expecting_damage === true || topIntensity(m) >= FELT_ADVICE_INTENSITY) return { kind: "felt" };
  const loc = locateRegion(incident.latitude, incident.longitude);
  if (!loc.offshore) return { kind: "felt" };
  if (loc.distanceKm != null && loc.distanceKm < NEAR_COAST_KM) return { kind: "felt" };
  return { kind: "offshore", distanceKm: loc.distanceKm };
}

/** Advice line for an offshore quake: that it was at sea, PHIVOLCS's damage
 *  expectation if stated, and where to follow updates. Never says "safe".
 *  (No distance of ours: the title already has PHIVOLCS's own, from a town.) */
export function offshoreQuakeLine(incident: Incident, locale: Locale): string {
  const noDamage = incident.metadata.eq_expecting_damage === false ? ` ${t(locale).common.card.expectNoDamage}` : "";
  if (locale === "fil") {
    return `Nasa dagat ang episentro, hindi malapit sa baybayin.${noDamage} Sundan ang mga abiso ng PHIVOLCS, pati ang anumang impormasyon tungkol sa tsunami.`; // NEEDS NATIVE REVIEW
  }
  return `The epicentre is at sea, not near the coast.${noDamage} Follow PHIVOLCS updates, including any tsunami information.`;
}
