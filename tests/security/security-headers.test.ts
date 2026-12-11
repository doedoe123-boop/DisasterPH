import { describe, expect, it } from "vitest";
import { COMMON_SECURITY_HEADERS, contentSecurityPolicy, terrainOrigin } from "@/lib/security-headers";

const directive = (csp: string, name: string) => csp.split("; ").find((d) => d.startsWith(name + " "));

describe("Content Security Policy", () => {
  const prod = contentSecurityPolicy();

  it("blocks framing, plugins, foreign forms and <base>", () => {
    expect(directive(prod, "frame-ancestors")).toBe("frame-ancestors 'none'");
    expect(directive(prod, "object-src")).toBe("object-src 'none'");
    expect(directive(prod, "form-action")).toBe("form-action 'self'");
    expect(directive(prod, "base-uri")).toBe("base-uri 'self'");
  });

  it("allows scripts only from DisasterPH, and no eval outside development", () => {
    expect(directive(prod, "script-src")).toBe("script-src 'self' 'unsafe-inline'");
    expect(directive(contentSecurityPolicy({ dev: true }), "script-src")).toContain("'unsafe-eval'");
  });

  it("lets the map reach its tile host and run its worker", () => {
    expect(directive(prod, "connect-src")).toBe("connect-src 'self' https://tiles.openfreemap.org");
    expect(directive(prod, "worker-src")).toBe("worker-src 'self' blob:");
  });

  it("adds the terrain tile host only when it is a valid https template", () => {
    expect(terrainOrigin("https://dem.example.org/terrarium/{z}/{x}/{y}.png")).toBe("https://dem.example.org");
    expect(terrainOrigin("http://dem.example.org/{z}/{x}/{y}.png")).toBeNull();
    expect(terrainOrigin("not a url")).toBeNull();
    expect(terrainOrigin(undefined)).toBeNull();
    const withDem = contentSecurityPolicy({ terrainTiles: "https://dem.example.org/{z}/{x}/{y}.png" });
    expect(directive(withDem, "connect-src")).toContain("https://dem.example.org");
    expect(directive(withDem, "img-src")).toContain("https://dem.example.org");
  });

  it("other headers: no sniffing, no framing, location only for DisasterPH itself", () => {
    const h = Object.fromEntries(COMMON_SECURITY_HEADERS.map(({ key, value }) => [key, value]));
    expect(h["X-Content-Type-Options"]).toBe("nosniff");
    expect(h["X-Frame-Options"]).toBe("DENY");
    expect(h["Permissions-Policy"]).toContain("geolocation=(self)");
    expect(h["Permissions-Policy"]).toContain("camera=()");
  });
});

describe("Content Security Policy: Supabase Auth for staff sign-in", () => {
  it("adds the Supabase project origin to connect-src, https only", () => {
    const csp = contentSecurityPolicy({ supabaseUrl: "https://abcd.supabase.co" });
    expect(directive(csp, "connect-src")).toBe("connect-src 'self' https://tiles.openfreemap.org https://abcd.supabase.co");
    expect(directive(contentSecurityPolicy({ supabaseUrl: "http://abcd.supabase.co" }), "connect-src")).toBe("connect-src 'self' https://tiles.openfreemap.org");
    expect(directive(contentSecurityPolicy({}), "connect-src")).toBe("connect-src 'self' https://tiles.openfreemap.org");
  });
});
