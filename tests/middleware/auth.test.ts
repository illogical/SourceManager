import { describe, it, expect, beforeEach } from "bun:test"
import { isIpAllowed, resolveClientIp } from "../../src/middleware/auth"

// Pure helpers only. validateToken and the route guard need a mocked config, so
// they are covered in tests/vitest/routes/v1Auth.test.ts.

describe("isIpAllowed", () => {
  it("allows all IPs when allowedIps is empty", () => {
    expect(isIpAllowed("1.2.3.4", [])).toBe(true)
    expect(isIpAllowed("192.168.1.100", [])).toBe(true)
  })

  it("allows exact IP match", () => {
    expect(isIpAllowed("203.0.113.5", ["203.0.113.5"])).toBe(true)
  })

  it("rejects non-matching exact IP", () => {
    expect(isIpAllowed("203.0.113.6", ["203.0.113.5"])).toBe(false)
  })

  it("allows IP within CIDR /24 prefix", () => {
    expect(isIpAllowed("192.168.1.50", ["192.168.1.0/24"])).toBe(true)
    expect(isIpAllowed("192.168.1.254", ["192.168.1.0/24"])).toBe(true)
  })

  it("rejects IP outside CIDR /24 prefix", () => {
    expect(isIpAllowed("192.168.2.1", ["192.168.1.0/24"])).toBe(false)
    expect(isIpAllowed("10.0.0.1", ["192.168.1.0/24"])).toBe(false)
  })

  it("checks multiple CIDR entries in list", () => {
    const list = ["10.0.0.0/24", "192.168.1.0/24"]
    expect(isIpAllowed("10.0.0.5", list)).toBe(true)
    expect(isIpAllowed("192.168.1.5", list)).toBe(true)
    expect(isIpAllowed("172.16.0.1", list)).toBe(false)
  })

  it("matches exact IP even when list contains only CIDRs", () => {
    // Exact match check runs before CIDR check
    expect(isIpAllowed("10.0.0.1", ["10.0.0.1"])).toBe(true)
  })

  it("honours prefix lengths other than /24", () => {
    expect(isIpAllowed("10.200.3.4", ["10.0.0.0/8"])).toBe(true)
    expect(isIpAllowed("100.127.255.255", ["100.64.0.0/10"])).toBe(true)
    expect(isIpAllowed("100.128.0.0", ["100.64.0.0/10"])).toBe(false)
    expect(isIpAllowed("192.168.1.9", ["192.168.1.8/32"])).toBe(false)
    expect(isIpAllowed("8.8.8.8", ["0.0.0.0/0"])).toBe(true)
  })

  it("refuses unknown addresses and ignores malformed entries", () => {
    expect(isIpAllowed(null, ["0.0.0.0/0"])).toBe(false)
    expect(isIpAllowed("not-an-ip", ["0.0.0.0/0"])).toBe(false)
    expect(isIpAllowed("10.0.0.1", ["10.0.0.0/99", "999.0.0.0/8"])).toBe(false)
  })

  it("matches IPv4-mapped and loopback IPv6 addresses", () => {
    expect(isIpAllowed("::ffff:192.168.1.5", ["192.168.1.0/24"])).toBe(true)
    expect(isIpAllowed("::1", ["127.0.0.1"])).toBe(true)
  })
})

describe("resolveClientIp", () => {
  it("trusts X-Forwarded-For only from a loopback peer", () => {
    expect(resolveClientIp("127.0.0.1", "100.101.1.2")).toBe("100.101.1.2")
    expect(resolveClientIp("::1", "100.101.1.2")).toBe("100.101.1.2")
    expect(resolveClientIp("192.168.1.5", "100.101.1.2")).toBe("192.168.1.5")
  })

  it("takes the nearest non-loopback hop", () => {
    expect(resolveClientIp("127.0.0.1", "1.2.3.4, 100.101.1.2, ::1")).toBe("100.101.1.2")
  })

  it("falls back to the peer", () => {
    expect(resolveClientIp("127.0.0.1", undefined)).toBe("127.0.0.1")
    expect(resolveClientIp("127.0.0.1", "127.0.0.1")).toBe("127.0.0.1")
    expect(resolveClientIp(null, "100.101.1.2")).toBe(null)
  })
})
