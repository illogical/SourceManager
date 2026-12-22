import Elysia from "elysia"
import { getConfig } from "../config"
import { isAgentRoute, isIpAllowed, resolveClientIp, validateToken } from "../middleware/auth"
import { configRoute } from "./config"
import { reposRoute } from "./repos"
import { tailscaleRoute } from "./tailscale"
import { updateRoute } from "./update"

interface PeerIpSource {
  requestIP(request: Request): { address: string } | null
}

/**
 * All authenticated routes behind one guard: IP allowlist, then token, then
 * token scope. Lives outside index.ts so tests can mount it without starting
 * the server.
 */
export function createV1Routes(
  getPeerIp: (request: Request, server: PeerIpSource | null) => string | null =
    (request, server) => server?.requestIP(request)?.address ?? null,
) {
  return new Elysia().group("/v1", (app) =>
    app
      .onBeforeHandle(({ headers, request, route, server, set }) => {
        const clientIp = resolveClientIp(getPeerIp(request, server), headers["x-forwarded-for"])
        if (!isIpAllowed(clientIp, getConfig().server.allowedIps)) {
          set.status = 403
          return { error: "Forbidden: client IP is not in server.allowedIps" }
        }

        const scope = validateToken(headers)
        if (!scope) {
          set.status = 401
          return { error: "Unauthorized: missing or invalid X-DevServer-Token" }
        }
        if (scope === "agent" && !isAgentRoute(request.method, route)) {
          set.status = 403
          return { error: "Forbidden: the agent token cannot call this route" }
        }
      })
      .use(reposRoute)
      .use(updateRoute)
      .use(configRoute)
      .use(tailscaleRoute)
  )
}
