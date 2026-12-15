import { describe, expect, it } from "vitest";
import { rateLimitAddress } from "./service";

describe("rate-limit key of a client address (B-08)", () => {
  it("keeps IPv4 as is and groups IPv6 by its /64", () => {
    expect(rateLimitAddress("198.51.100.7")).toBe("198.51.100.7");
    expect(rateLimitAddress("2001:db8:85a3:0:1:2:3:4")).toBe("2001:db8:85a3:0::/64");
    expect(rateLimitAddress("2001:db8:85a3::9")).toBe("2001:db8:85a3:0::/64");
    expect(rateLimitAddress("2001:0DB8:0001:0002::1")).toBe("2001:db8:1:2::/64");
    expect(rateLimitAddress("::1")).toBe("0:0:0:0::/64");
    expect(rateLimitAddress(null)).toBe("unknown");
  });
});
