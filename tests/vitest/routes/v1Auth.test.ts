import { beforeEach, describe, expect, it, vi } from "vitest"
import type { AppConfig, RepoConfig, ServiceConfig } from "../../../src/types"

// Exercises the real /v1 guard with every route mounted; only the side effects
// behind the routes are mocked.

const FULL = "full-token"
const AGENT = "agent-token"

const service: ServiceConfig = {
  id: "app-web",
  displayName: "Web",
  packageManager: "bun",
  scriptName: "dev",
  port: 3000,
  healthUrl: "http://localhost:3000/health",
  healthMode: "ping",
  tags: [],
  allowedIps: [],
  tailscaleServiceName: "app",
  tailnetExposureMode: "tailscale-service",
  tailscaleServiceTarget: "http://127.0.0.1:3000",
}
const repo: RepoConfig = {
  id: "app",
  displayName: "App",
  repoPath: "/dev/app",
  defaultBranch: "main",
  services: [service],
}

const mocks = vi.hoisted(() => ({
  config: {} as AppConfig,
  logRun: vi.fn(async (_report: unknown) => {}),
}))

vi.mock("../../../src/config", () => ({
  getConfig: () => mocks.config,
  getAllServices: () => [{ repo, service }],
  requireRepo: () => repo,
  requireService: () => ({ repo, service }),
}))
vi.mock("../../../src/services/git", () => ({
  gitStatus: async () => ({ clean: true, output: "" }),
}))
vi.mock("../../../src/services/healthCheck", () => ({
  checkHealth: async () => ({ status: "pass", durationMs: 1 }),
}))
vi.mock("../../../src/services/installer", () => ({ runInstall: vi.fn() }))
vi.mock("../../../src/services/runLogger", () => ({
  logRun: mocks.logRun,
  readRecentLogs: async () => [],
}))
vi.mock("../../../src/services/processManager", () => ({
  processManager: {
    getProcess: () => null,
    getDockerRefusal: async () => null,
    start: async () => ({ success: true, message: "Started" }),
    stop: async () => ({ success: true, alreadyStopped: false, message: "Stopped" }),
    restart: async () => ({ success: true, message: "Restarted" }),
  },
}))
vi.mock("../../../src/services/configEditor", () => ({
  readEditableConfig: () => ({}),
  validateEditableConfig: () => ({ valid: true, errors: [], warnings: [] }),
  diffEditableConfig: () => ({ changes: [], changeCount: 0 }),
  applyEditableConfig: async () => {},
  setTailscaleServiceEnabled: () => {},
}))
vi.mock("../../../src/services/tailscale", () => ({
  tailscaleExecutor: {},
  prepareTailscaleForStop: async () => null,
  restoreTailscaleWhenReady: async () => {},
  getNamedServiceConfig: () => ({}),
  readMachineStatus: async () => ({ state: "connected", backendState: null, tailnetDomain: null, tags: [], error: null }),
  readServeConfig: async () => ({ services: {} }),
  checkTailscaleService: () => ({}),
  enableTailscaleService: async () => {},
  disableTailscaleService: async () => {},
  TailscaleCommandError: class extends Error {},
  TailscaleUnavailableError: class extends Error {},
}))

const { createV1Routes } = await import("../../../src/routes/v1")

interface RouteCase {
  route: string
  agent: boolean
  body?: object
}

const S = "/v1/repos/:repoId/services/:serviceId"
const T = "/v1/tailscale/services/:serviceId/service"
const ROUTES: RouteCase[] = [
  { route: "GET /v1/repos", agent: true },
  { route: "GET /v1/repos/:repoId", agent: true },
  { route: `GET ${S}`, agent: true },
  { route: `GET ${S}/logs`, agent: true },
  { route: "POST /v1/repos/:repoId/update", agent: true, body: { dryRun: true } },
  { route: `POST ${S}/update`, agent: true, body: { dryRun: true } },
  { route: `POST ${S}/start`, agent: false },
  { route: `POST ${S}/stop`, agent: false },
  { route: `POST ${S}/restart`, agent: false },
  { route: "GET /v1/config", agent: false },
  { route: "POST /v1/config/validate", agent: false, body: { config: {} } },
  { route: "POST /v1/config/apply", agent: false, body: { config: {} } },
  { route: "GET /v1/tailscale/status", agent: false },
  { route: `POST ${T}/enable`, agent: false },
  { route: `POST ${T}/disable`, agent: false },
]

interface CallOptions {
  token?: string
  body?: object
  peerIp?: string | null
  forwardedFor?: string
}

function call(route: string, { token, body, peerIp = null, forwardedFor }: CallOptions = {}) {
  const [method, pattern] = route.split(" ")
  const path = pattern.replace(":repoId", repo.id).replace(":serviceId", service.id)
  const headers: Record<string, string> = {}
  if (token !== undefined) headers["x-devserver-token"] = token
  if (forwardedFor) headers["x-forwarded-for"] = forwardedFor
  if (body) headers["content-type"] = "application/json"
  return createV1Routes(() => peerIp).handle(
    new Request(`http://localhost${path}`, { method, headers, body: body && JSON.stringify(body) }),
  )
}

beforeEach(() => {
  mocks.logRun.mockClear()
  mocks.config = {
    workspacePath: "/dev",
    server: { port: 17106, token: FULL, agentToken: AGENT, allowedIps: [] },
    repos: [repo],
  }
})

describe("/v1 token scopes", () => {
  it("covers every registered route", () => {
    const registered = createV1Routes().routes
      .map(({ method, path }) => `${method} ${path.replace(/\/$/, "")}`)
    expect(registered.sort()).toEqual(ROUTES.map(({ route }) => route).sort())
  })

  describe.each(ROUTES)("$route", ({ route, agent, body }) => {
    it("returns 401 without a token", async () => {
      expect((await call(route, { body })).status).toBe(401)
    })

    it("returns 401 for a wrong token", async () => {
      expect((await call(route, { body, token: "wrong" })).status).toBe(401)
    })

    it("accepts the full token", async () => {
      expect((await call(route, { body, token: FULL })).status).toBe(200)
    })

    it(`returns ${agent ? 200 : 403} for the agent token`, async () => {
      expect((await call(route, { body, token: AGENT })).status).toBe(agent ? 200 : 403)
    })
  })

  it("never matches an unset or empty agent token", async () => {
    for (const agentToken of [undefined, ""]) {
      mocks.config.server.agentToken = agentToken
      for (const token of [undefined, "", "undefined", AGENT]) {
        expect((await call("GET /v1/repos", { token })).status).toBe(401)
      }
    }
  })
})

describe("update scope", () => {
  const updates = ["POST /v1/repos/:repoId/update", `POST ${S}/update`]

  it.each(updates)("records the scope in the run log: %s", async (route) => {
    for (const [token, scope] of [[AGENT, "agent"], [FULL, "full"]]) {
      mocks.logRun.mockClear()
      const res = await call(route, { token, body: { dryRun: true } })
      expect(await res.json()).toMatchObject({ scope })
      expect(mocks.logRun).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ scope }))
    }
  })

  it.each(updates)("refuses a forced restart by the agent: %s", async (route) => {
    const body = { dryRun: true, restartMode: "always" }
    expect((await call(route, { token: AGENT, body })).status).toBe(403)
    expect(mocks.logRun).not.toHaveBeenCalled()
    expect((await call(route, { token: FULL, body })).status).toBe(200)
  })
})

describe("server.allowedIps", () => {
  const status = async (peerIp: string | null, forwardedFor?: string) =>
    (await call("GET /v1/repos", { token: FULL, peerIp, forwardedFor })).status

  it("refuses unlisted and unknown clients, even with the full token", async () => {
    mocks.config.server.allowedIps = ["192.168.1.0/24"]
    expect(await status("192.168.1.20")).toBe(200)
    expect(await status("192.168.2.20")).toBe(403)
    expect(await status(null)).toBe(403)
  })

  it("uses the forwarded address behind a loopback proxy", async () => {
    mocks.config.server.allowedIps = ["100.64.0.0/10"]
    expect(await status("127.0.0.1", "100.101.1.2")).toBe(200)
    expect(await status("127.0.0.1", "192.168.1.20")).toBe(403)
    expect(await status("127.0.0.1")).toBe(403)
  })

  it("ignores a forged X-Forwarded-For", async () => {
    mocks.config.server.allowedIps = ["100.64.0.0/10"]
    expect(await status("192.168.1.20", "100.101.1.2")).toBe(403)
    expect(await status("127.0.0.1", "100.101.1.2, 192.168.1.20")).toBe(403)
  })
})
