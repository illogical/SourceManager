import type { StepResult } from "../types"

const BUILD_TIMEOUT_MS = 10 * 60_000
const OUTPUT_TAIL_CHARS = 2_000

/** Compose service names only: the value becomes a command argument. */
export const COMPOSE_SERVICE_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/

/** The same command a person would run by hand to deploy the service. */
export function manualRebuildCommand(service: string): string {
  return `docker compose up -d --build ${service}`
}

/**
 * Compose reads variables from the environment before the project's own .env,
 * so SourceManager's settings (including its tokens) must not reach it.
 */
export function composeEnvironment(
  env: Record<string, string | undefined> = process.env,
): Record<string, string | undefined> {
  return Object.fromEntries(
    Object.entries(env).filter(([name]) => !name.toUpperCase().startsWith("SOURCEMANAGER_")),
  )
}

/** Killing docker.exe alone leaves its compose plugin running on Windows. */
function killTree(proc: Bun.Subprocess): void {
  if (process.platform === "win32") {
    Bun.spawn(["taskkill", "/PID", String(proc.pid), "/T", "/F"], { stdout: "ignore", stderr: "ignore" })
  } else {
    proc.kill()
  }
}

/** Build the image, replace the container, and wait for its health check. */
export async function rebuildComposeService(
  repoPath: string,
  service: string,
  command: string[] = ["docker"],
  timeoutMs = BUILD_TIMEOUT_MS,
): Promise<StepResult> {
  const start = Date.now()
  const result = (status: StepResult["status"], message: string): StepResult =>
    ({ step: "rebuild", status, message, durationMs: Date.now() - start })

  if (!COMPOSE_SERVICE_RE.test(service)) {
    return result("failure", `Invalid Compose service name: "${service}"`)
  }

  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const proc = Bun.spawn(
      [...command, "compose", "up", "-d", "--build", "--wait", "--wait-timeout", "120", service],
      { cwd: repoPath, env: composeEnvironment(), stdout: "pipe", stderr: "pipe", windowsHide: true },
    )
    let timedOut = false
    timer = setTimeout(() => {
      timedOut = true
      killTree(proc)
    }, timeoutMs)

    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ])
    if (timedOut) return result("failure", `Rebuild of "${service}" timed out after ${timeoutMs / 1000}s`)
    if (exitCode !== 0) {
      const output = `${stdout}\n${stderr}`.trim().slice(-OUTPUT_TAIL_CHARS)
      return result("failure", output || `docker compose exited with code ${exitCode}`)
    }
    return result("success", `Rebuilt and restarted "${service}"`)
  } catch (err) {
    return result("failure", `Could not run docker compose: ${(err as Error).message}`)
  } finally {
    clearTimeout(timer)
  }
}
