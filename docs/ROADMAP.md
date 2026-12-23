# SourceManager Roadmap

**Last reviewed:** 2026-12-22

## Purpose

SourceManager exists so code can be edited on **any computer**, pushed to
GitHub, and then shown live on the always-on Windows dev server
(**tiny-tower**) without anyone working on that machine directly.

```text
laptop / desktop ──git push──▶ GitHub
                                   │
          trigger (agent, Action, or poll)
                                   ▼
tiny-tower: SourceManager ──git pull (ff-only)──▶ project reloads ──▶ live on Tailnet
```

The first client is **Hermes**, an AI agent. Hermes calls SourceManager's
token-protected API over the Tailnet to pull the latest changes. Editing on
tiny-tower over VS Code Remote should become the exception.

## Decisions (2026-12-22)

| Topic | Decision |
|---|---|
| Runtime | **Bun** (Bun + Elysia API, React + Vite dashboard). The Node/Express "unified portal" on `single-process` is abandoned. |
| Host | SourceManager runs natively on **Windows tiny-tower** and advertises `svc:sourcemanager`. |
| App hosting target | [Docker project hosting](features/docker-project-hosting/README.md): each project runs in its own Compose stack with a Tailscale sidecar, and SourceManager becomes a read-only status portal plus Git update portal. |
| Docker deploys | An update may rebuild a Compose service that sets `docker.rebuildOnUpdate`. MemoryApi development does; production is deployed by hand. Agents can trigger it only for a commit that isn't deployed yet. |
| First agent client | Hermes |
| Push-to-live | Hermes for on-demand updates, plus a **daily** SourceManager scheduled pull with a catch-up run at startup. No GitHub Actions or webhooks. See [scheduled updates](features/scheduled-updates.md). |

## Priorities

| # | Priority | Outcome | Status |
|---|---|---|---|
| 0 | Re-orient and document | This roadmap, README intent, and superseded plans marked | Done |
| 1 | Dependency refresh on Bun | See [Priority 1](#priority-1-dependency-refresh) | Not started |
| 2 | `svc:sourcemanager` working on tiny-tower | See [Priority 2](#priority-2-svcsourcemanager-on-tiny-tower) | In progress; second-device check pending |
| 3 | Hermes integration | See [Priority 3](#priority-3-hermes-integration) | Code done; tiny-tower rollout pending |
| 4 | Daily scheduled updates | [scheduled-updates.md](features/scheduled-updates.md) | Planned |
| 5 | Docker project hosting | [docker-project-hosting/](features/docker-project-hosting/README.md), in its stated order | Planned |
| 5a | Docker status and guarded start, stop and restart on the dashboard | [docker-status-and-restart.md](features/docker-status-and-restart.md). Can land as soon as the first labeled stack (DevPlanner) runs | Planned |

### Priority 1: Dependency refresh

- Apply patch and minor updates: `elysia` 1.4.34, `@elysiajs/static` 1.4.12,
  `vite` 8.4, `react`/`react-dom` 19.3, `lucide-react`, `@vitejs/plugin-react`,
  and the Testing Library packages.
- Replace `bun-types` (`latest`) with a pinned `@types/bun`.
- Evaluate replacing `@elysiajs/swagger` with `@elysiajs/openapi`, keeping the
  `/swagger` path.
- Do major upgrades as a separate step: `vitest` 5, `jsdom` 31,
  `@testing-library/jest-dom` 8.
- Pin Bun with `"packageManager": "bun@<version>"` and match the version on
  tiny-tower.
- Optionally run Vitest with `bunx --bun vitest` so tests run on Bun instead of
  Node.
- Gate: `bun run test:all`, `bunx tsc --noEmit`, and `bun run frontend:build`
  all pass.

### Priority 2: `svc:sourcemanager` on tiny-tower

Fixed on 2026-12-22:

- The startup task builds the dashboard and runs `bun run start`, so `:17106`
  serves the dashboard and the API. It uses a PowerShell path that survives
  Store updates.
- Tailscale reconciliation runs after the server listens. Before, SourceManager
  could fail its own health check and drain `svc:sourcemanager`.
- SourceManager refuses to start, stop or restart a service whose port is
  published by Docker. Killing that port's owner would kill Docker Desktop.
- `frontend/vite.config.ts` allows the SourceManager hostnames.
- Tailscale commands run one at a time. In parallel, draining one service at
  startup could undo advertising another.
- The startup script's `Stop` ends the Bun process too, and a second instance
  fails to start instead of silently sharing the port.
- Vitest no longer overwrites `data/projects.json` when run from a `c:` path.

Still to verify: `https://sourcemanager.<tailnet>.ts.net` from a **second**
Tailnet device (Tailscale Services don't hairpin), and an unattended start after
a Windows logon.

Verification checklist:
[SO-6C registration and verification](features/SO-6C-service-registration-and-dashboard-ux.md#phase-2-verify-each-service-manual-checklist).
Also validate the Windows Scheduled Task, which is still pending from
[remove-docker-and-windows-startup.md](features/remove-docker-and-windows-startup.md).

### Priority 3: Hermes integration

The code is done: agent token, repo-scoped update, IP allowlist and `buildTag`.
Still to do on tiny-tower: set `SOURCEMANAGER_AGENT_TOKEN`, give it to Hermes,
and confirm the tailnet grant.

- Make sure Hermes's device has a tailnet grant to `svc:sourcemanager:443`. The
  current grants cover `autogroup:admin`, `tag:client`, and `tag:monitoring`.
- Hermes usage lives in [agent-instructions.md](agent-instructions.md#hermes-quick-start).
- Add a repo-scoped `POST /v1/repos/:repoId/update`. Clients such as Hermes and
  GitHub Actions should target it, because the Docker portal plan removes the
  per-service routes.
- Add a **scoped agent token** (see [below](#agent-token)) and give it to
  Hermes in place of the full-access token.
- Agents push to GitHub from wherever they work, then call the update route
  so tiny-tower pulls. Once projects run in Docker, agents can also read
  container console output to troubleshoot a failed update. They get no
  container start/stop/restart. See
  [docker-status-and-restart.md](features/docker-status-and-restart.md#who-can-do-what).
- Fold in the `buildTag` field on `/health` from the
  `sourcemanager-health-tag` branch, so callers can see which build is loaded.

#### Agent token

Without this, one token (`SOURCEMANAGER_TOKEN`) unlocks every `/v1` route, including
config edits and process start/stop. Hermes only needs to read status and
pull.

- Add an optional `SOURCEMANAGER_AGENT_TOKEN` in `.env`, next to the existing
  token. When it's unset, nothing changes.
- In the `/v1` guard ([src/routes/v1.ts](../src/routes/v1.ts)), have `validateToken`
  ([src/middleware/auth.ts](../src/middleware/auth.ts)) return a scope,
  `full` or `agent`, rather than a boolean. `AGENT_ROUTES` in the
  same file lists the routes `agent` may call, and agent-scoped calls to
  anything else get `403`.
- The agent scope allows:
  - `GET /v1/repos` and `GET /v1/repos/:repoId`
  - service status and service logs (the `GET` routes under `/v1/repos`)
  - the update routes: the current per-service
    `POST /v1/repos/:repoId/services/:serviceId/update`, and the
    repo-scoped `POST /v1/repos/:repoId/update`. `restartMode: "always"` is
    refused, because it would be a process restart by another name
  - read-only Docker status and console output, once
    [5a](features/docker-status-and-restart.md#who-can-do-what) lands
- The agent scope is refused:
  - `/v1/config` (read, validate, apply)
  - process start, stop and restart
  - Tailscale enable and disable
  - container start, stop and restart (5a)
- Record which scope made each update call in the run log, so a pull by
  Hermes is distinguishable from a dashboard pull.
- Update [agent-instructions.md](agent-instructions.md#hermes-quick-start) so
  it documents only the routes the agent scope allows, and tells Hermes to
  send the agent token.
- Tests: each route with no token, the agent token and the full token. The
  full token keeps working everywhere. With `SOURCEMANAGER_AGENT_TOKEN` unset,
  a request can't match an empty agent token.

`server.allowedIps` is now enforced in the same guard; see the
[README security notes](../README.md#security-notes). The per-service
`allowedIps` field is still validated but not enforced. Docker hosting should
either use it or remove it.

## Branch disposition

No branch is deleted without explicit approval. The old branches were cleaned up
with approval on 2026-12-22; `master` is the only long-lived branch.

| Branch | Disposition |
|---|---|
| `master` | Baseline: Bun, child-process manager, named Tailscale Services |
| `docker-support` | Deleted. Merged in #2 |
| `single-process` | **Superseded** and deleted; kept as tag `archive/single-process`. Node/Express migration, which conflicts with the Bun decision |
| `process-handling` | **Superseded** by Docker hosting and deleted; kept as tag `archive/process-handling`. Mine it for ideas only |
| `less-clutter` | Deleted. Its changes were already in `master` |
| `sourcemanager-health-tag` | Deleted. `buildTag` on `/health` replaced it, using the Git commit |

## Superseded plans

- [service-stop-functionality.md](features/service-stop-functionality.md)
- [service-persistence-and-startup-reconciliation.md](features/service-persistence-and-startup-reconciliation.md)
- The `unified-node-express-portal` plan set, which exists only in the tag `archive/single-process`

## Open questions

- Should LMApi and MemoryApi move to Bun to match everything else? Their Docker
  plans currently assume Node (Debian-slim) images. That decision belongs to
  each repository.
- Should Hermes eventually reach SourceManager as an MCP server (Streamable
  HTTP), like it does DevPlanner, instead of through REST calls?
