// PHIVOLCS volcano list of 30 Nov 2026: Mayon's newest English link is a LAHAR ADVISORY,
// the daily bulletin is the next one. The fetch must use the daily bulletin for the level
// and danger zone, and show the advisory in PHIVOLCS's words.
// Run: npm run test:integration -- volcano-advisory-test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";

const DIR = new URL("./fixtures/phivolcs-volcano-2026-11-30/", import.meta.url);
const page = (n) => readFileSync(new URL(n + ".html", DIR), "utf8");

// Serve saved pages instead of PHIVOLCS: replace the app's https-text module.
const pages = {
  "https://wovodat.phivolcs.dost.gov.ph/bulletin/list-of-bulletin": page("list"),
  "https://wovodat.phivolcs.dost.gov.ph/bulletin/activity-mvo?bid=15210&lang=en": page("mvo"),
  "https://wovodat.phivolcs.dost.gov.ph/bulletin/activity-kvo?bid=15207&lang=en": page("kvo"),
  "https://wovodat.phivolcs.dost.gov.ph/bulletin/activity-tvo?bid=15206&lang=en": page("tvo"),
  "https://wovodat.phivolcs.dost.gov.ph/bulletin/activity-bvo?bid=15209&lang=en": page("bvo"),
};
globalThis.__pages = pages;
globalThis.__requested = [];
const MOCK = "data:text/javascript," + encodeURIComponent(`
export async function fetchPhivolcsText(url) {
  globalThis.__requested.push(url);
  const text = globalThis.__pages[url];
  return text === undefined ? { status: 404, text: "" } : { status: 200, text };
}`);
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "./https-text" && ctx.parentURL?.includes("phivolcs-volcano")) return { url: MOCK, shortCircuit: true };
    return next(spec, ctx);
  },
});

// The saved pages are from 30 Nov 2026: run as if it were 1 PM PHT that day
// (advisories are shown for 2 days after issue, so the real date would fail).
const FIXTURE_NOW = Date.parse("2026-11-30T05:00:00Z");
Date.now = () => FIXTURE_NOW;

const V = await import(new URL(ROOT_URL + "/src/lib/ingest/phivolcs-volcano.ts").href);
const log = [];
const ok = (m) => log.push("PASS " + m);

{
  const links = V.parseAllBulletinLinks(page("list"));
  assert.deepEqual(links.mvo.map((u) => u.match(/bid=(\d+)/)[1]), ["15210", "15208"]);
  const adv = V.parseVolcanoAdvisory(page("mvo"));
  assert.equal(adv.title, "LAHAR ADVISORY FOR MAYON VOLCANO AFFECTED BY SHEARLINE AND EASTERLIES");
  assert.equal(adv.issuedAt, "2026-11-30T04:00:00.000Z"); // 12:00 PM PHT
  assert.equal(adv.paragraphs.length, 3);
  assert.match(adv.paragraphs[0], /^Based on the Heavy Rainfall Warning No\. 3/);
  assert.ok(adv.paragraphs.every((p) => !/[<>]/.test(p)), "no markup in paragraphs");
  assert.equal(V.parseVolcanoAdvisory(page("kvo")), null, "a daily bulletin is not an advisory");
  assert.throws(() => V.parseVolcanoBulletin(page("mvo")), /layout not recognised/);
  ok("list: Mayon advisory (15210) before its daily bulletin (15208); advisory read as published (title, 12:00 PM PHT, 3 paragraphs, no markup)");
}

{
  // The daily bulletin 15208 is not saved: first run without it.
  const r1 = await V.fetchPhivolcsVolcanoes();
  const m1 = r1.events.find((e) => e.id === "PHIVOLCS:volcano-mvo");
  assert.equal(m1.metadata.alert_level, 3, "level from PHIVOLCS's list still shown");
  assert.equal(m1.metadata.advisory_title, "LAHAR ADVISORY FOR MAYON VOLCANO AFFECTED BY SHEARLINE AND EASTERLIES");
  assert.equal(r1.uncertain, true, "daily bulletin missing: source marked as having problems");
  assert.match(r1.note, /Mayon: bulletin unavailable/);
  ok("daily bulletin unreadable: level from the list, advisory shown, source flagged (not 'healthy')");
}

{
  // Now with the daily bulletin of 30 Nov (bid 15208).
  pages["https://wovodat.phivolcs.dost.gov.ph/bulletin/activity-mvo?bid=15208&lang=en"] = page("mvo-15208");
  const before = globalThis.__requested.length;
  const r2 = await V.fetchPhivolcsVolcanoes();
  const m2 = r2.events.find((e) => e.id === "PHIVOLCS:volcano-mvo");
  assert.equal(m2.metadata.pdz_radius_km, 6);
  assert.match(m2.metadata.bulletin_url, /bid=15208/);
  assert.equal(m2.metadata.advisory_url, "https://wovodat.phivolcs.dost.gov.ph/bulletin/activity-mvo?bid=15210&lang=en");
  assert.ok(!globalThis.__requested.slice(before).includes("https://wovodat.phivolcs.dost.gov.ph/bulletin/activity-mvo?bid=15210&lang=en"), "advisory fetched once (cached)");
  assert.ok(!r2.uncertain, "all bulletins read");
  assert.match(r2.note, /Advisory: Mayon/);
  ok("advisory first, then the daily bulletin: 6 km danger zone and bulletin link from the bulletin; advisory kept and cached; source not flagged");
}

{
  // Advisories drop off two days after issue.
  const statuses = [{ code: "mvo", name: "Mayon", level: 3 }];
  const adv = { mvo: { url: "https://wovodat.phivolcs.dost.gov.ph/x", advisory: V.parseVolcanoAdvisory(page("mvo")) } };
  const at = Date.parse("2026-11-30T04:00:00Z");
  const fresh = V.volcanoIncidents(statuses, {}, new Date(at).toISOString(), at + 3_600_000, adv)[0];
  const old = V.volcanoIncidents(statuses, {}, new Date(at).toISOString(), at + V.ADVISORY_SHOW_MS + 1, adv)[0];
  assert.ok(fresh.metadata.advisory_title);
  assert.equal(old.metadata.advisory_title, null);
  ok("advisory shown for 2 days after issue, then dropped");
}

console.log(log.join("\n"));
console.log(`${log.length} PASS`);
