import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createStaffSession, hasRole, readStaffSession, STAFF_SESSION_TTL_SECONDS } from "@/lib/staff/session";

const USER = "8f14e45f-ceea-4b6a-9a4f-6f7e0c1a2b3c";
const NOW = Date.parse("2026-12-07T06:00:00Z");

describe("staff session cookie", () => {
  beforeEach(() => {
    process.env.STAFF_SESSION_SECRET = "s".repeat(40);
  });
  afterEach(() => {
    delete process.env.STAFF_SESSION_SECRET;
  });

  it("round-trips user, session version and an 8-hour expiry", () => {
    const value = createStaffSession(USER, 3, NOW)!;
    expect(readStaffSession(value, NOW)).toEqual({ userId: USER, version: 3, expiresAt: NOW / 1000 + STAFF_SESSION_TTL_SECONDS });
  });

  it("rejects expired, tampered, re-signed with another secret, or malformed values", () => {
    const value = createStaffSession(USER, 1, NOW)!;
    expect(readStaffSession(value, NOW + STAFF_SESSION_TTL_SECONDS * 1000)).toBeNull();
    expect(readStaffSession(value.replace(`${USER}.1.`, `${USER}.2.`), NOW)).toBeNull();
    process.env.STAFF_SESSION_SECRET = "t".repeat(40);
    expect(readStaffSession(value, NOW)).toBeNull();
    expect(readStaffSession("garbage", NOW)).toBeNull();
    expect(readStaffSession(undefined, NOW)).toBeNull();
  });

  it("issues nothing without a long enough secret, or for a bad user id or version", () => {
    process.env.STAFF_SESSION_SECRET = "short";
    expect(createStaffSession(USER, 1, NOW)).toBeNull();
    process.env.STAFF_SESSION_SECRET = "s".repeat(40);
    expect(createStaffSession("not-a-uuid", 1, NOW)).toBeNull();
    expect(createStaffSession(USER, 0, NOW)).toBeNull();
  });

  it("roles are hierarchical", () => {
    expect(hasRole("admin", "moderator")).toBe(true);
    expect(hasRole("moderator", "reviewer")).toBe(true);
    expect(hasRole("reviewer", "moderator")).toBe(false);
  });
});
