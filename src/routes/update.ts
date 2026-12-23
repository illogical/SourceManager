import Elysia, { t } from "elysia"
import { requireRepo, requireService } from "../config"
import { validateToken } from "../middleware/auth"
import {
  gitCheckout,
  gitFetch,
  gitPull,
  gitStatus,
  detectDependencyChanges,
} from "../services/git"
import { checkHealth } from "../services/healthCheck"
import { runInstall } from "../services/installer"
import { processManager } from "../services/processManager"
import { logRun } from "../services/runLogger"
import {
  prepareTailscaleForStop,
  restoreTailscaleWhenReady,
  tailscaleExecutor,
} from "../services/tailscale"
import type {
  InstallMode,
  InstallRunResult,
  RepoConfig,
  RepoRunReport,
  RestartMode,
  RestartRunResult,
  RunReport,
  ServiceConfig,
  StepResult,
  TokenScope,
  UpdateAccepted,
  UpdateRequest,
} from "../types"

function makeId(): string {
  return crypto.randomUUID()
}

function skipped(step: string, reason: string): StepResult {
  return { step, status: "skipped", message: reason, durationMs: 0 }
}

async function restartWithTailnet(repo: RepoConfig, service: ServiceConfig) {
  const refusal = await processManager.getDockerRefusal(service)
  if (refusal) return { success: false, message: refusal }

  await prepareTailscaleForStop(service, tailscaleExecutor)
  const result = await processManager.restart(repo, service)
  if (result.success) {
    void restoreTailscaleWhenReady(
      service,
      async () => (await checkHealth(service)).status === "pass",
      tailscaleExecutor,
    )
  }
  return result
}

// ── Workflow ──────────────────────────────────────────────────────────────────

interface UpdateRun {
  repo: RepoConfig
  runId: string
  startedAt: string
  runStart: number
  scope: TokenScope | undefined
  branch: string
  installMode: InstallMode
  restartMode: RestartMode
  dryRun: boolean
}

interface GitOutcome {
  steps: StepResult[]
  updated: boolean
  reason: string
  needsInstall: boolean
  /** Set when the run must stop before touching any service. */
  abortedBy?: string
}

type ServiceOutcome = Pick<RunReport, "installRun" | "restartRun" | "healthStatus" | "steps">

function startRun(repo: RepoConfig, body: UpdateRequest, scope: TokenScope | null): UpdateRun {
  return {
    repo,
    runId: makeId(),
    startedAt: new Date().toISOString(),
    runStart: Date.now(),
    scope: scope ?? undefined,
    branch: body.branch ?? repo.defaultBranch,
    installMode: body.installMode ?? "auto",
    restartMode: body.restartMode ?? "auto",
    dryRun: body.dryRun ?? false,
  }
}

/** Step 1. Refuses a dirty worktree so local changes are never overwritten. */
async function runPrecheck({ repo }: UpdateRun): Promise<GitOutcome> {
  const start = Date.now()
  const { clean, output } = await gitStatus(repo.repoPath)
  return {
    steps: [{
      step: "precheck",
      status: clean ? "success" : "failure",
      message: clean ? "Working tree is clean" : `Working tree is dirty:\n${output}`,
      durationMs: Date.now() - start,
    }],
    updated: false,
    reason: clean ? "" : "Aborted: working tree has uncommitted changes",
    needsInstall: false,
    abortedBy: clean ? undefined : "precheck failed",
  }
}

/** Steps 2–5: fetch, checkout, fast-forward pull, dependency check. */
async function runGitSteps(run: UpdateRun, precheck: GitOutcome): Promise<GitOutcome> {
  const { repo, branch, dryRun } = run
  const steps = [...precheck.steps]

  if (dryRun) {
    for (const step of ["fetch", "checkout", "pull", "depCheck"]) steps.push(skipped(step, "dry run"))
    return { steps, updated: false, reason: "Dry run — no mutations applied", needsInstall: false }
  }

  const abort = (reason: string, abortedBy: string): GitOutcome =>
    ({ steps, updated: false, reason, needsInstall: false, abortedBy })

  const fetchStep = await gitFetch(repo.repoPath)
  steps.push(fetchStep)
  if (fetchStep.status === "failure") return abort("Fetch failed", "fetch failed")

  const checkoutStep = await gitCheckout(repo.repoPath, branch)
  steps.push(checkoutStep)
  if (checkoutStep.status === "failure") {
    return abort(`Checkout of branch "${branch}" failed`, "checkout failed")
  }

  const pullStep = await gitPull(repo.repoPath, branch)
  steps.push(pullStep)
  if (pullStep.status === "failure") return abort("Pull failed", "pull failed")

  const depStart = Date.now()
  const needsInstall = await detectDependencyChanges(repo.repoPath)
  steps.push({
    step: "depCheck",
    status: "success",
    message: needsInstall ? "Dependency files changed" : "No dependency changes detected",
    durationMs: Date.now() - depStart,
  })

  return {
    steps,
    updated: !pullStep.message.includes("Already up to date"),
    reason: pullStep.message,
    needsInstall,
  }
}

/**
 * Steps 6–8 for one service: install, restart, health check. `installs` is
 * shared across a run so services with the same install command install once.
 */
async function runServiceSteps(
  run: UpdateRun,
  service: ServiceConfig,
  needsInstall: boolean,
  installs: Map<string, StepResult>,
): Promise<ServiceOutcome> {
  const { repo, installMode, restartMode, dryRun } = run
  const steps: StepResult[] = []
  let installRun: InstallRunResult
  let restartRun: RestartRunResult

  // ── Step 6: Install ────────────────────────────────────────────────────────
  if (dryRun || installMode === "never") {
    const reason = dryRun ? "dry run" : "installMode=never"
    steps.push(skipped("install", reason))
    installRun = { status: "skipped", reason }
  } else if (installMode === "always" || needsInstall) {
    const key = JSON.stringify([service.packageManager, service.installCommand || null])
    const installStep = installs.get(key) ?? await runInstall(repo.repoPath, service)
    installs.set(key, installStep)
    steps.push(installStep)
    installRun = {
      status: installStep.status,
      reason: installStep.message,
      durationMs: installStep.durationMs,
    }
  } else {
    steps.push(skipped("install", "no dependency changes (installMode=auto)"))
    installRun = { status: "skipped", reason: "no dependency changes" }
  }

  // ── Step 7: Restart ────────────────────────────────────────────────────────
  if (dryRun || restartMode === "never") {
    const reason = dryRun ? "dry run" : "restartMode=never"
    steps.push(skipped("restart", reason))
    restartRun = { status: "skipped", reason }
  } else if (restartMode === "always") {
    const start = Date.now()
    const result = await restartWithTailnet(repo, service)
    const status = result.success ? "success" : "failure"
    const durationMs = Date.now() - start
    steps.push({ step: "restart", status, message: result.message, durationMs })
    restartRun = { status, reason: result.message, durationMs }
  } else {
    steps.push(skipped("restart", "restartMode=auto — will check health first"))
    restartRun = { status: "skipped", reason: "restartMode=auto — deferring to health check result" }
  }

  // ── Step 8: Health check ───────────────────────────────────────────────────
  if (dryRun) {
    steps.push(skipped("health", "dry run"))
    return { steps, installRun, restartRun, healthStatus: "skipped" }
  }

  const health = await checkHealth(service)
  steps.push({
    step: "health",
    status: health.status === "pass" ? "success" : "failure",
    message: health.detail ?? (health.status === "pass" ? "Health check passed" : "Health check failed"),
    durationMs: health.durationMs,
  })
  if (restartMode !== "auto" || health.status === "pass") {
    return { steps, installRun, restartRun, healthStatus: health.status }
  }

  const start = Date.now()
  const result = await restartWithTailnet(repo, service)
  const status = result.success ? "success" : "failure"
  const durationMs = Date.now() - start
  steps.push({
    step: "restart",
    status,
    message: `Auto-restart triggered (health failed): ${result.message}`,
    durationMs,
  })
  restartRun = { status, reason: `Health failure triggered restart: ${result.message}`, durationMs }

  const retry = await checkHealth(service)
  steps.push({
    step: "health-retry",
    status: retry.status === "pass" ? "success" : "failure",
    message: retry.detail ?? (retry.status === "pass" ? "Health check passed after restart" : "Health check still failing after restart"),
    durationMs: retry.durationMs,
  })
  return { steps, installRun, restartRun, healthStatus: retry.status }
}

function buildReport(
  run: UpdateRun,
  service: ServiceConfig,
  git: GitOutcome,
  outcome: ServiceOutcome,
  durationMs = Date.now() - run.runStart,
): RunReport {
  return {
    runId: run.runId,
    serviceId: service.id,
    repoId: run.repo.id,
    scope: run.scope,
    startedAt: run.startedAt,
    durationMs,
    branch: run.branch,
    dryRun: run.dryRun,
    updated: git.updated,
    reason: git.reason,
    installRun: outcome.installRun,
    restartRun: outcome.restartRun,
    healthStatus: outcome.healthStatus,
    steps: [...git.steps, ...outcome.steps],
  }
}

function skippedOutcome(reason: string): ServiceOutcome {
  return {
    steps: [],
    installRun: { status: "skipped", reason },
    restartRun: { status: "skipped", reason },
    healthStatus: "skipped",
  }
}

/**
 * Pull once, then finish each service in turn. Every service gets its own run
 * log entry under the shared runId, so per-service logs show repo updates too.
 */
async function executeUpdate(run: UpdateRun, services: ServiceConfig[], precheck: GitOutcome) {
  const git = precheck.abortedBy ? precheck : await runGitSteps(run, precheck)
  const installs = new Map<string, StepResult>()
  const outcomes: ServiceOutcome[] = []
  const reports: RunReport[] = []

  for (const service of services) {
    const outcome = git.abortedBy
      ? skippedOutcome(git.abortedBy)
      : await runServiceSteps(run, service, git.needsInstall, installs)
    const report = buildReport(run, service, git, outcome)
    await logRun(report)
    outcomes.push(outcome)
    reports.push(report)
  }
  return { git, outcomes, reports }
}

/** Log an "in progress" entry per service, then run the workflow after responding. */
async function acceptInBackground(
  run: UpdateRun,
  services: ServiceConfig[],
  precheck: GitOutcome,
): Promise<UpdateAccepted> {
  const pending = { ...precheck, reason: "background run accepted — in progress" }
  for (const service of services) {
    await logRun(buildReport(run, service, pending, skippedOutcome("pending"), 0))
  }

  setImmediate(() => {
    executeUpdate(run, services, precheck)
      .catch((err) => console.error(`[update] background run ${run.runId} failed:`, err))
  })

  return {
    runId: run.runId,
    repoId: run.repo.id,
    startedAt: run.startedAt,
    branch: run.branch,
    status: "accepted",
    message: "Update accepted — running in background. Poll /logs for the result.",
  }
}

function combineHealth(outcomes: ServiceOutcome[]): RunReport["healthStatus"] {
  if (outcomes.some((o) => o.healthStatus === "fail")) return "fail"
  return outcomes.every((o) => o.healthStatus === "pass") ? "pass" : "skipped"
}

/** The agent token cannot restart processes, so it cannot force one here either. */
function isForcedRestartRefused(scope: TokenScope | null, body: UpdateRequest): boolean {
  return scope === "agent" && body.restartMode === "always"
}

const FORCED_RESTART_ERROR = {
  error: 'Forbidden: the agent token cannot use restartMode "always"',
}

// ── Routes ────────────────────────────────────────────────────────────────────

const updateBody = t.Object({
  branch: t.Optional(t.String()),
  installMode: t.Optional(t.Union([t.Literal("auto"), t.Literal("always"), t.Literal("never")])),
  restartMode: t.Optional(t.Union([t.Literal("auto"), t.Literal("always"), t.Literal("never")])),
  dryRun: t.Optional(t.Boolean()),
  background: t.Optional(t.Boolean()),
})

export const updateRoute = new Elysia({ prefix: "/repos/:repoId" })
  // POST /repos/:repoId/update
  .post(
    "/update",
    async ({ params, body, headers, set }) => {
      const scope = validateToken(headers)
      if (isForcedRestartRefused(scope, body)) {
        set.status = 403
        return FORCED_RESTART_ERROR
      }

      const repo = requireRepo(params.repoId)
      const run = startRun(repo, body, scope)
      const precheck = await runPrecheck(run)
      if (body.background && !precheck.abortedBy) {
        set.status = 202
        return acceptInBackground(run, repo.services, precheck)
      }

      const { git, outcomes } = await executeUpdate(run, repo.services, precheck)
      const report: RepoRunReport = {
        runId: run.runId,
        repoId: repo.id,
        scope: run.scope,
        startedAt: run.startedAt,
        durationMs: Date.now() - run.runStart,
        branch: run.branch,
        dryRun: run.dryRun,
        updated: git.updated,
        reason: git.reason,
        healthStatus: combineHealth(outcomes),
        steps: git.steps,
        services: outcomes.map((outcome, i) => ({ serviceId: repo.services[i].id, ...outcome })),
      }
      return report
    },
    {
      params: t.Object({ repoId: t.String() }),
      body: updateBody,
      detail: { summary: "Pull a repo once and refresh all its services", tags: ["Update"] },
    },
  )

  // POST /repos/:repoId/services/:serviceId/update
  .post(
    "/services/:serviceId/update",
    async ({ params, body, headers, set }) => {
      const scope = validateToken(headers)
      if (isForcedRestartRefused(scope, body)) {
        set.status = 403
        return FORCED_RESTART_ERROR
      }

      const { repo, service } = requireService(params.serviceId)
      const run = startRun(repo, body, scope)
      const precheck = await runPrecheck(run)
      if (body.background && !precheck.abortedBy) {
        set.status = 202
        return { ...await acceptInBackground(run, [service], precheck), serviceId: service.id }
      }

      const { reports } = await executeUpdate(run, [service], precheck)
      return reports[0]
    },
    {
      params: t.Object({ repoId: t.String(), serviceId: t.String() }),
      body: updateBody,
      detail: { summary: "Trigger git update workflow", tags: ["Update"] },
    },
  )
