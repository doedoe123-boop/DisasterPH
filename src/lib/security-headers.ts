/**
 * HTTP security headers for every response (next.config.ts `headers()`).
 *
 * Content Security Policy without nonces (Next.js guide "Content Security
 * Policy" → "Without Nonces"): nonces would force every page to render per
 * request, including the static ones, which costs load time on slow phones.
 * 'unsafe-inline' stays for scripts (Next's inline bootstrap and the theme
 * script in the layout) and styles (MapLibre and animations set inline
 * styles). What the policy still does: no scripts from other sites, no
 * plugins, no framing of DisasterPH, no form posts or <base> elsewhere, and
 * network requests only to DisasterPH and the map tile host.
 *
 * Hosts the browser loads from:
 * - tiles.openfreemap.org: map style, vector tiles, fonts (glyphs), sprites;
 *   also cached by the service worker (public/sw.js)
 * - fonts.googleapis.com / fonts.gstatic.com: Inter and JetBrains Mono
 *   (src/app/globals.css @import)
 * - the terrain (DEM) tile host, only when NEXT_PUBLIC_TERRAIN_DEM_TILES is set
 * - the Supabase project (NEXT_PUBLIC_SUPABASE_URL): Supabase Auth, called from
 *   the staff sign-in page only
 * The map's worker is a same-origin module (src/lib/maplibre-loader.ts); the
 * PHIVOLCS epicentre maps come through our own /api/quake-map relay.
 */

export const MAP_TILE_ORIGIN = "https://tiles.openfreemap.org";
const FONT_CSS_ORIGIN = "https://fonts.googleapis.com";
const FONT_FILE_ORIGIN = "https://fonts.gstatic.com";
/** Vercel Analytics loads its debug script from here in development only. */
const DEV_ANALYTICS_ORIGIN = "https://va.vercel-scripts.com";

/** The https origin of a URL, or null if unset or not https. */
export function httpsOrigin(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
}

/** The https origin of the terrain tile template, or null if unset or not https. */
export function terrainOrigin(template: string | undefined): string | null {
  if (!template) return null;
  try {
    const url = new URL(template.replace(/\{[xyz]\}/g, "0"));
    return url.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
}

export function contentSecurityPolicy({ dev = false, terrainTiles, supabaseUrl }: { dev?: boolean; terrainTiles?: string; supabaseUrl?: string } = {}): string {
  const dem = terrainOrigin(terrainTiles);
  const supabase = httpsOrigin(supabaseUrl);
  const extra = (...hosts: (string | null | false)[]) => hosts.filter(Boolean).join(" ");
  const directives: [string, string][] = [
    ["default-src", "'self'"],
    ["script-src", extra("'self'", "'unsafe-inline'", dev && "'unsafe-eval'", dev && DEV_ANALYTICS_ORIGIN)],
    ["style-src", extra("'self'", "'unsafe-inline'", FONT_CSS_ORIGIN)],
    ["font-src", extra("'self'", "data:", FONT_FILE_ORIGIN)],
    ["img-src", extra("'self'", "data:", "blob:", MAP_TILE_ORIGIN, dem)],
    ["connect-src", extra("'self'", MAP_TILE_ORIGIN, dem, supabase, dev && "ws:", dev && DEV_ANALYTICS_ORIGIN)],
    ["worker-src", "'self' blob:"],
    ["manifest-src", "'self'"],
    ["frame-src", "'none'"],
    ["object-src", "'none'"],
    ["base-uri", "'self'"],
    ["form-action", "'self'"],
    ["frame-ancestors", "'none'"],
  ];
  return directives.map(([name, value]) => `${name} ${value}`).join("; ");
}

/** Headers for every response, pages and API alike. */
export const COMMON_SECURITY_HEADERS: { key: string; value: string }[] = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // "Use my location" needs geolocation; nothing uses the camera, microphone or payments.
  { key: "Permissions-Policy", value: "geolocation=(self), camera=(), microphone=(), payment=(), usb=()" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Strict-Transport-Security", value: "max-age=63072000" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
];
