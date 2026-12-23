import { execFileSync } from "node:child_process"
import { dirname } from "node:path"
import { fileURLToPath } from "node:url"
import Elysia, { t } from "elysia"

const startedAt = Date.now()

/** Commit checked out when this process loaded its code, or "unknown" without git. */
function readBuildTag(): string {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      cwd: dirname(fileURLToPath(import.meta.url)),
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    }).trim() || "unknown"
  } catch {
    return "unknown"
  }
}

// Read once at startup: a later pull must not change the tag of the running build.
const buildTag = readBuildTag()

export const healthRoute = new Elysia().get(
  "/health",
  () => ({
    status: "ok",
    version: "1.0.0",
    buildTag,
    uptimeMs: Date.now() - startedAt,
  }),
  {
    detail: { summary: "API health check", tags: ["Health"] },
    response: t.Object({
      status: t.String(),
      version: t.String(),
      buildTag: t.String(),
      uptimeMs: t.Number(),
    }),
  }
)
