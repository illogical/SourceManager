import { getConfig } from "../config"
import type { TokenScope } from "../types"

// ── Client IP allowlist ───────────────────────────────────────────────────────

const LOOPBACK_CIDR = "127.0.0.0/8"

/** Map IPv4-mapped IPv6 and IPv6 loopback to plain IPv4 (the allowlist is IPv4-only). */
function normalizeIp(ip: string): string {
  const trimmed = ip.trim().toLowerCase()
  if (trimmed === "::1") return "127.0.0.1"
  return trimmed.startsWith("::ffff:") ? trimmed.slice(7) : trimmed
}

function parseIpv4(ip: string): number | null {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return null
  const octets = ip.split(".").map(Number)
  if (octets.some((octet) => octet > 255)) return null
  return octets.reduce((acc, octet) => acc * 256 + octet, 0)
}

function cidrContains(cidr: string, ip: number): boolean {
  const [network, bitsRaw = "32"] = cidr.split("/")
  const base = parseIpv4(network)
  const bits = Number(bitsRaw)
  if (base === null || !Number.isInteger(bits) || bits < 0 || bits > 32) return false
  const blockSize = 2 ** (32 - bits)
  return Math.floor(base / blockSize) === Math.floor(ip / blockSize)
}

/** An empty allowlist allows everyone; otherwise an unknown or unlisted IP is refused. */
export function isIpAllowed(clientIp: string | null, allowedIps: string[]): boolean {
  if (allowedIps.length === 0) return true
  const ip = clientIp === null ? null : parseIpv4(normalizeIp(clientIp))
  if (ip === null) return false
  return allowedIps.some((cidr) => cidrContains(cidr, ip))
}

/**
 * Resolve the real client address. Tailscale Serve and the Vite dev proxy both
 * connect from loopback, so X-Forwarded-For is trusted only from a loopback
 * peer. The nearest non-loopback hop wins: entries further left are supplied by
 * the client and can be forged.
 */
export function resolveClientIp(
  peerIp: string | null,
  forwardedFor: string | undefined,
): string | null {
  if (peerIp === null) return null
  const peer = normalizeIp(peerIp)
  if (!forwardedFor || !isIpAllowed(peer, [LOOPBACK_CIDR])) return peer
  const hops = forwardedFor.split(",").map(normalizeIp)
  return hops.reverse().find((hop) => !isIpAllowed(hop, [LOOPBACK_CIDR])) ?? peer
}

// ── Token scope ───────────────────────────────────────────────────────────────

/** Return the scope the request's token grants, or null when it is missing or invalid. */
export function validateToken(headers: Record<string, string | undefined>): TokenScope | null {
  const { server } = getConfig()
  const token = headers["x-devserver-token"]
  if (!token) return null
  if (token === server.token) return "full"
  if (server.agentToken && token === server.agentToken) return "agent"
  return null
}

/**
 * Every route the agent token may call. Anything not listed is refused, so a
 * new route stays full-token-only until it is added here.
 */
const AGENT_ROUTES = new Set([
  "GET /v1/repos",
  "GET /v1/repos/:repoId",
  "GET /v1/repos/:repoId/services/:serviceId",
  "GET /v1/repos/:repoId/services/:serviceId/logs",
  "POST /v1/repos/:repoId/update",
  "POST /v1/repos/:repoId/services/:serviceId/update",
])

/** `route` is the matched route pattern, not the request path. */
export function isAgentRoute(method: string, route: string): boolean {
  return AGENT_ROUTES.has(`${method} ${route.replace(/\/$/, "")}`)
}
