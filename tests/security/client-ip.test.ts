import { describe, expect, it } from "vitest";
import { clientIp } from "@/lib/rate-limit";

const req = (headers: Record<string, string>) => new Request("https://example.test/api/reports", { headers });

describe("client IP for rate limits", () => {
  it("on Vercel: x-real-ip only, a client-sent x-forwarded-for is ignored", () => {
    const forged = req({ "x-forwarded-for": "6.6.6.6", "x-real-ip": "203.0.113.7" });
    expect(clientIp(forged, true)).toBe("203.0.113.7");
    expect(clientIp(req({ "x-forwarded-for": "6.6.6.6" }), true)).toBe("unknown");
  });

  it("outside Vercel (local development): first x-forwarded-for entry, then x-real-ip", () => {
    expect(clientIp(req({ "x-forwarded-for": "198.51.100.1, 10.0.0.1", "x-real-ip": "203.0.113.7" }), false)).toBe("198.51.100.1");
    expect(clientIp(req({ "x-real-ip": "203.0.113.7" }), false)).toBe("203.0.113.7");
    expect(clientIp(req({}), false)).toBe("unknown");
  });

  it("reads the VERCEL environment variable by default", () => {
    const forged = req({ "x-forwarded-for": "6.6.6.6", "x-real-ip": "203.0.113.7" });
    const before = process.env.VERCEL;
    process.env.VERCEL = "1";
    expect(clientIp(forged)).toBe("203.0.113.7");
    delete process.env.VERCEL;
    expect(clientIp(forged)).toBe("6.6.6.6");
    if (before !== undefined) process.env.VERCEL = before;
  });
});
