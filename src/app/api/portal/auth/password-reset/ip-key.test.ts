import { describe, expect, it } from "vitest";
import { resetIpLimitKey } from "./ip-key";

describe("password reset per IP key: IPv6 grouped by /64", () => {
  it("gives every address in one /64 the same key, whatever the spelling", () => {
    const key = "2001:db8:1:2::/64";
    for (const ip of [
      "2001:db8:1:2:3:4:5:6",
      "2001:DB8:0001:0002::1",
      "2001:db8:1:2::ffff",
      "2001:0db8:1:2:aaaa:bbbb:cccc:dddd",
      "2001:db8:1:2:0:0:0:9",
    ]) {
      expect(resetIpLimitKey(ip)).toBe(key);
    }
  });

  it("gives different /64 networks different keys", () => {
    expect(resetIpLimitKey("2001:db8:1:3::1")).not.toBe(resetIpLimitKey("2001:db8:1:2::1"));
  });

  it("groups the compressed forms ::1 and :: with their /64", () => {
    expect(resetIpLimitKey("::1")).toBe("0:0:0:0::/64");
    expect(resetIpLimitKey("0:0:0:0:0:0:0:2")).toBe("0:0:0:0::/64");
  });

  it("counts IPv4-mapped IPv6 addresses as their IPv4 address", () => {
    expect(resetIpLimitKey("::ffff:192.0.2.128")).toBe("192.0.2.128");
    expect(resetIpLimitKey("::ffff:c000:280")).toBe("192.0.2.128");
    expect(resetIpLimitKey("0:0:0:0:0:FFFF:192.0.2.128")).toBe("192.0.2.128");
  });

  it("keeps IPv4 per address, unchanged", () => {
    expect(resetIpLimitKey("203.0.113.9")).toBe("203.0.113.9");
    expect(resetIpLimitKey("203.0.113.10")).toBe("203.0.113.10");
  });

  it("keeps the current behaviour for values that are not valid addresses", () => {
    for (const bad of ["garbage", "1:2:3:4:5:6:7:8:9", "1::2::3", "12345::1", "fe80::1%eth0", "::ffff:999.0.2.1", "01.2.3.4", "::g"]) {
      expect(resetIpLimitKey(bad)).toBe(bad);
    }
  });
});
