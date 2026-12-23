import Elysia, { t } from "elysia"
import { getConfig, requireRepo, requireService } from "../config"
import { processManager } from "../services/processManager"
import { checkHealth } from "../services/healthCheck"
import { readRecentLogs } from "../services/runLogger"
import {
  prepareTailscaleForStop,
  restoreTailscaleWhenReady,
  tailscaleExecutor,
} from "../services/tailscale"
import type { LifecycleState, ServiceConfig } from "../types"

interface ServiceLifecycle {
  state: LifecycleState
  pid: number | null
  startedAt: string | null
  readySince: string | null
  uptimeMs: number | null
  command: string | null
  lastError: string | null
}

async function buildLifecycle(service: ServiceConfig): Promise<ServiceLifecycle> {
  const state = processManager.getProcess(service.id)
  if (!state) {
    const health = await checkHealth(service)
    return {
      state: health.status === "pass" ? "running" : "stopped",
      pid: null,
      startedAt: null,
      readySince: health.status === "pass" ? new Date().toISOString() : null,
      uptimeMs: null,
      command: null,
      lastError: null,
    }
  }
  const uptimeMs = state.lifecycleState === "running" && state.readySince
    ? Date.now() - new Date(state.readySince).getTime()
    : null
  return {
    state: state.lifecycleState,
    pid: state.pid,
    startedAt: state.startedAt,
    readySince: state.readySince ?? null,
    uptimeMs,
    command: state.command,
    lastError: state.lastError ?? null,
  }
}

function buildServiceSummary(service: ServiceConfig, lifecycle: ServiceLifecycle) {
  return {
    id: service.id,
    displayName: service.displayName,
    packageManager: service.packageManager,
    scriptName: service.scriptName,
    port: service.port,
    healthUrl: service.healthUrl,
    healthMode: service.healthMode,
    tags: service.tags,
    allowedIps: service.allowedIps,
    docker: service.docker ?? null,
    lifecycle,
    tailnet: buildTailnet(service),
  }
}

function buildTailnet(service: ServiceConfig) {
  if (!service.tailnetHostname && !service.tailscaleServiceName) return null
  return {
    hostname: service.tailnetHostname ?? service.tailscaleServiceName ?? "",
    domain: service.tailnetDomain ?? null,
    serveEnabled: service.tailscaleServeEnabled ?? false,
    serveMode: service.tailscaleServeMode ?? null,
    serveTarget: service.tailscaleServeTarget ?? null,
    exposureMode: service.tailnetExposureMode ?? (
      service.tailnetHostname && service.tailscaleServeTarget ? "tailscale-service" : null
    ),
    serviceName: service.tailscaleServiceName ?? service.tailnetHostname ?? null,
    serviceEnabled: service.tailscaleServiceEnabled ?? service.tailscaleServeEnabled ?? false,
    servicePort: service.tailscaleServicePort ?? 443,
    serviceTarget: service.tailscaleServiceTarget ?? service.tailscaleServeTarget ?? null,
  }
}

/** Drain before a stop or restart, unless processManager is going to refuse it. */
async function prepareTailnet(service: ServiceConfig) {
  if (await processManager.getDockerRefusal(service)) return null
  return prepareTailscaleForStop(service, tailscaleExecutor)
}

export const reposRoute = new Elysia({ prefix: "/repos" })
  // GET /repos
  .get(
    "/",
    async () => {
      const config = getConfig()
      const repos = await Promise.all(config.repos.map(async (repo) => ({
        id: repo.id,
        displayName: repo.displayName,
        repoPath: repo.repoPath,
        defaultBranch: repo.defaultBranch,
        services: await Promise.all(repo.services.map(async (service) => (
          buildServiceSummary(service, await buildLifecycle(service))
        ))),
      })))
      return { repos }
    },
    { detail: { summary: "List all repos and services", tags: ["Repos"] } }
  )

  // GET /repos/:repoId
  .get(
    "/:repoId",
    async ({ params }) => {
      const repo = requireRepo(params.repoId)
      return {
        id: repo.id,
        displayName: repo.displayName,
        repoPath: repo.repoPath,
        defaultBranch: repo.defaultBranch,
        services: await Promise.all(repo.services.map(async (service) => (
          buildServiceSummary(service, await buildLifecycle(service))
        ))),
      }
    },
    {
      params: t.Object({ repoId: t.String() }),
      detail: { summary: "Get a repo by ID", tags: ["Repos"] },
    }
  )

  // GET /repos/:repoId/services/:serviceId
  .get(
    "/:repoId/services/:serviceId",
    async ({ params }) => {
      const repo = requireRepo(params.repoId)
      const { service } = requireService(params.serviceId)
      // Also validate serviceId belongs to this repo
      if (service.id !== params.serviceId || !repo.services.some((s) => s.id === params.serviceId)) {
        throw new Error(`Service "${params.serviceId}" not found in repo "${params.repoId}"`)
      }
      return buildServiceSummary(service, await buildLifecycle(service))
    },
    {
      params: t.Object({ repoId: t.String(), serviceId: t.String() }),
      detail: { summary: "Get a service by ID", tags: ["Repos"] },
    }
  )

  // GET /repos/:repoId/services/:serviceId/logs
  .get(
    "/:repoId/services/:serviceId/logs",
    async ({ params, query }) => {
      requireRepo(params.repoId)
      const { service } = requireService(params.serviceId)
      const n = Math.min(Math.max(1, query.n ?? 20), 100)
      const logs = await readRecentLogs(service.id, n)
      return { serviceId: service.id, count: logs.length, logs: logs.reverse() }
    },
    {
      params: t.Object({ repoId: t.String(), serviceId: t.String() }),
      query: t.Object({ n: t.Optional(t.Numeric()) }),
      detail: { summary: "Get recent run logs for a service", tags: ["Repos"] },
    }
  )

  // POST /repos/:repoId/services/:serviceId/start
  .post(
    "/:repoId/services/:serviceId/start",
    async ({ params, set }) => {
      const repo = requireRepo(params.repoId)
      const { service } = requireService(params.serviceId)
      const result = await processManager.start(repo, service)
      if (result.success) {
        void restoreTailscaleWhenReady(
          service,
          async () => (await checkHealth(service)).status === "pass",
          tailscaleExecutor,
        )
      }
      if (!result.success) set.status = 500
      return {
        serviceId: service.id,
        repoId: repo.id,
        success: result.success,
        message: result.message,
        diagnostics: result.diagnostics ?? null,
        portKillResult: result.portKillResult ?? null,
        lifecycle: await buildLifecycle(service),
      }
    },
    {
      params: t.Object({ repoId: t.String(), serviceId: t.String() }),
      detail: { summary: "Start a service", tags: ["Lifecycle"] },
    }
  )

  // POST /repos/:repoId/services/:serviceId/stop
  .post(
    "/:repoId/services/:serviceId/stop",
    async ({ params, set }) => {
      const repo = requireRepo(params.repoId)
      const { service } = requireService(params.serviceId)
      const tailnetPreparation = await prepareTailnet(service)
      const result = await processManager.stop(service, repo)
      if (!result.success) set.status = 500
      return {
        serviceId: service.id,
        repoId: repo.id,
        success: result.success,
        alreadyStopped: result.alreadyStopped,
        message: result.message,
        diagnostics: result.diagnostics ?? null,
        tailnetPreparation,
        lifecycle: await buildLifecycle(service),
      }
    },
    {
      params: t.Object({ repoId: t.String(), serviceId: t.String() }),
      detail: { summary: "Stop a service (idempotent)", tags: ["Lifecycle"] },
    }
  )

  // POST /repos/:repoId/services/:serviceId/restart
  .post(
    "/:repoId/services/:serviceId/restart",
    async ({ params, set }) => {
      const repo = requireRepo(params.repoId)
      const { service } = requireService(params.serviceId)
      const tailnetPreparation = await prepareTailnet(service)
      const result = await processManager.restart(repo, service)
      if (result.success) {
        void restoreTailscaleWhenReady(
          service,
          async () => (await checkHealth(service)).status === "pass",
          tailscaleExecutor,
        )
      }
      if (!result.success) set.status = 500
      return {
        serviceId: service.id,
        repoId: repo.id,
        success: result.success,
        message: result.message,
        diagnostics: result.diagnostics ?? null,
        portKillResult: result.portKillResult ?? null,
        tailnetPreparation,
        lifecycle: await buildLifecycle(service),
      }
    },
    {
      params: t.Object({ repoId: t.String(), serviceId: t.String() }),
      detail: { summary: "Restart a service", tags: ["Lifecycle"] },
    }
  )
