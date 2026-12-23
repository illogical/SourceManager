// ── Auth ──────────────────────────────────────────────────────────────────────

/** What a valid token may do: everything, or only read status and pull updates. */
export type TokenScope = "full" | "agent"

// ── Server config ─────────────────────────────────────────────────────────────

export interface ServerConfig {
  port: number
  frontendPort?: number
  token: string
  /** Optional limited token for agents such as Hermes. */
  agentToken?: string
  allowedIps: string[]
}

export interface ProjectsFileServerConfig {
  frontendPort?: number
  allowedIps?: string[]
  /** @deprecated Configure SOURCEMANAGER_PORT in .env instead. */
  port?: number
  /** @deprecated Configure SOURCEMANAGER_TOKEN in .env instead. */
  token?: string
}

// ── Service config (one runnable process) ─────────────────────────────────────

/** Marks a service as owned by Docker Compose rather than SourceManager. */
export interface DockerServiceConfig {
  /** Service name in the repo's docker-compose.yml. */
  service: string
  /** Rebuild and replace the container when an update brings a new commit. */
  rebuildOnUpdate?: boolean
}

export interface ServiceConfig {
  id: string
  displayName: string
  packageManager: "auto" | "bun" | "npm" | "yarn" | "pnpm"
  scriptName: string
  port: number
  healthUrl: string
  healthMode: "ping" | "full"
  tags: string[]
  installCommand?: string | null
  allowedIps: string[]
  docker?: DockerServiceConfig
  // Tailnet metadata — optional; validated in SO-2 but not acted on until SO-6
  tailnetHostname?: string
  tailnetDomain?: string
  tailscaleServeEnabled?: boolean
  tailscaleServeMode?: "https"
  tailscaleServeTarget?: string
  // SO-6C named Tailscale Service configuration
  tailnetExposureMode?: "tailscale-service"
  tailscaleServiceName?: string
  tailscaleServiceEnabled?: boolean
  tailscaleServiceProtocol?: "https"
  tailscaleServicePort?: number
  tailscaleServiceTarget?: string
}

// ── Repo config (groups one or more services sharing a repository) ─────────────

export interface RepoConfig {
  id: string
  displayName: string
  repoPath: string
  defaultBranch: string
  services: ServiceConfig[]
}

// ── App config ────────────────────────────────────────────────────────────────

export interface AppConfig {
  workspacePath: string
  server: ServerConfig
  repos: RepoConfig[]
}

export interface ProjectsFileConfig {
  server: ProjectsFileServerConfig
  repos: RepoConfig[]
}

export interface RuntimeConfigSummary {
  port: number
  workspacePath: string
  tokenConfigured: boolean
}

// ── Lifecycle state machine ───────────────────────────────────────────────────

export type LifecycleState = "starting" | "running" | "stopping" | "stopped" | "failed"

export interface ServiceProcessState {
  serviceId: string
  repoId: string
  pid: number
  port: number
  startedAt: string    // ISO 8601
  command: string
  lifecycleState: LifecycleState
  readySince?: string  // ISO 8601; set when health first passes after start
  lastError?: string   // set when lifecycleState is "failed"
}

// ── Port map entry ────────────────────────────────────────────────────────────

export interface PortEntry {
  port: number
  serviceId: string
  pid: number
  status: "running" | "stopped"
}

// ── Health check ──────────────────────────────────────────────────────────────

export type HealthCheckResult =
  | { status: "pass"; durationMs: number; detail?: string }
  | { status: "fail"; durationMs: number; detail?: string }

// ── Minimal interface accepted by checkHealth ─────────────────────────────────

export interface HealthCheckable {
  healthUrl: string
  healthMode: "ping" | "full"
}

// ── Run/update types ──────────────────────────────────────────────────────────

export type StepStatus = "pending" | "success" | "failure" | "skipped"

export interface StepResult {
  step: string
  status: StepStatus
  message: string
  durationMs: number
}

export interface InstallRunResult {
  status: StepStatus
  reason: string
  durationMs?: number
}

export interface RestartRunResult {
  status: StepStatus
  reason: string
  durationMs?: number
}

export interface RunReport {
  runId: string
  serviceId: string
  repoId: string
  /** Scope of the token that triggered the run. Absent in older log entries. */
  scope?: TokenScope
  startedAt: string
  durationMs: number
  branch: string
  dryRun: boolean
  updated: boolean
  reason: string
  installRun: InstallRunResult
  restartRun: RestartRunResult
  healthStatus: "pass" | "fail" | "skipped"
  steps: StepResult[]
}

/** Per-service outcome of a repo-scoped update. */
export type ServiceUpdateResult = Pick<
  RunReport,
  "serviceId" | "installRun" | "restartRun" | "healthStatus" | "steps"
>

/** One pull, then install/restart/health for each service in the repo. */
export interface RepoRunReport
  extends Omit<RunReport, "serviceId" | "installRun" | "restartRun"> {
  services: ServiceUpdateResult[]
}

export interface LifecycleRunReport {
  kind: "lifecycle"
  action: "start" | "stop" | "restart"
  runId: string
  serviceId: string
  repoId: string
  startedAt: string
  durationMs: number
  status: "success" | "failure" | "skipped"
  reason: string
  steps: StepResult[]
  diagnostics?: Record<string, unknown>
}

export type InstallMode = "auto" | "always" | "never"
export type RestartMode = "auto" | "always" | "never"

export interface UpdateRequest {
  branch?: string
  installMode?: InstallMode
  restartMode?: RestartMode
  dryRun?: boolean
  background?: boolean
}

export interface UpdateAccepted {
  runId: string
  /** Absent for a repo-scoped update. */
  serviceId?: string
  repoId: string
  startedAt: string
  branch: string
  status: "accepted"
  message: string
}

// ── Config edit types ─────────────────────────────────────────────────────────

export interface EditableServerConfig {
  frontendPort: number
  allowedIps: string[]
}

export interface EditableServiceConfig {
  id: string
  displayName: string
  packageManager: "auto" | "bun" | "npm" | "yarn" | "pnpm"
  scriptName: string
  installCommand: string | null
  port: number
  healthUrl: string
  healthMode: "ping" | "full"
  tags: string[]
  allowedIps: string[]
  tailnetHostname?: string
  tailnetDomain?: string
  tailscaleServeEnabled?: boolean
  tailscaleServeMode?: "https"
  tailscaleServeTarget?: string
  tailnetExposureMode?: "tailscale-service"
  tailscaleServiceName?: string
  tailscaleServiceEnabled?: boolean
  tailscaleServiceProtocol?: "https"
  tailscaleServicePort?: number
  tailscaleServiceTarget?: string
}

export interface EditableRepoConfig {
  id: string
  displayName: string
  repoPath: string
  defaultBranch: string
  services: EditableServiceConfig[]
}

export interface EditableConfig {
  server: EditableServerConfig
  repos: EditableRepoConfig[]
}

export interface ValidationFieldError {
  path: string
  message: string
}

export interface ValidationResult {
  valid: boolean
  errors: ValidationFieldError[]
  warnings: ValidationFieldError[]
}

export interface ConfigDiffEntry {
  path: string
  oldValue: unknown
  newValue: unknown
}

export interface ConfigDiff {
  changes: ConfigDiffEntry[]
  changeCount: number
}

export class ValidationError extends Error {
  constructor(public readonly result: ValidationResult) {
    super("Config validation failed")
    this.name = "ValidationError"
  }
}
