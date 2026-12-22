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
| First agent client | Hermes |
| Push-to-live | Hermes for on-demand updates, plus a **daily** SourceManager scheduled pull with a catch-up run at startup. No GitHub Actions or webhooks. See [scheduled updates](features/scheduled-updates.md). |

## Priorities

| # | Priority | Outcome | Status |
|---|---|---|---|
| 0 | Re-orient and document | This roadmap, README intent, and superseded plans marked | Done |
| 1 | Dependency refresh on Bun | See [Priority 1](#priority-1-dependency-refresh) | Not started |
| 2 | `svc:sourcemanager` working on tiny-tower | See [Priority 2](#priority-2-svcsourcemanager-on-tiny-tower) | Not started |
| 3 | Hermes integration | See [Priority 3](#priority-3-hermes-integration) | Not started |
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
- Decide what to do with the unmerged `less-clutter` UI commit: cherry-pick it
  or drop it.
- Gate: `bun run test:all`, `bunx tsc --noEmit`, and `bun run frontend:build`
  all pass.

### Priority 2: `svc:sourcemanager` on tiny-tower

Likely reasons the Tailnet URL isn't serving:

1. The startup task runs `bun run dev`. The Tailnet target `:17106` serves the
   dashboard only from `frontend/dist`, which dev mode doesn't build. Change
   startup so it builds the frontend and then serves (API watch mode is still
   fine).
2. The host must carry `tag:dev-service-host`, and the gitignored
   `data/projects.json` must set `tailscaleServiceEnabled: true` for
   `sourcemanager-api`.
3. Tailscale Services don't hairpin. Test from a **second** Tailnet device, not
   from tiny-tower itself.

Also fix `frontend/vite.config.ts`: its `allowedHosts` list contains
copy-pasted DevPlanner hostnames.

Verification checklist:
[SO-6C registration and verification](features/SO-6C-service-registration-and-dashboard-ux.md#phase-2-verify-each-service-manual-checklist).
Also validate the Windows Scheduled Task, which is still pending from
[remove-docker-and-windows-startup.md](features/remove-docker-and-windows-startup.md).

### Priority 3: Hermes integration

- Make sure Hermes's device has a tailnet grant to `svc:sourcemanager:443`. The
  current grants cover `autogroup:admin`, `tag:client`, and `tag:monitoring`.
- Hermes usage lives in [agent-instructions.md](agent-instructions.md#hermes-quick-start).
- Add a repo-scoped `POST /v1/repos/:repoId/update`. Clients such as Hermes and
  GitHub Actions should target it, because the Docker portal plan removes the
  per-service routes.
- Fold in the `buildTag` field on `/health` from the
  `sourcemanager-health-tag` branch, so callers can see which build is loaded.

## Branch disposition

No branch is deleted without explicit approval.

| Branch | Disposition |
|---|---|
| `master` | Baseline: Bun, child-process manager, named Tailscale Services |
| `docker-support` | Current work. Holds the Docker hosting plan set and this roadmap |
| `origin/single-process` | **Superseded.** Node/Express migration, which conflicts with the Bun decision |
| `process-handling` / `origin/process-handling` | **Superseded** by Docker hosting, which removes process ownership. Mine it for ideas only |
| `origin/less-clutter` | One unmerged UI commit (`8ebce7e`). Cherry-pick or drop in Priority 1 |
| `origin/sourcemanager-health-tag` | Small `buildTag` addition on `/health`. Fold into Priority 3 |

## Superseded plans

- [service-stop-functionality.md](features/service-stop-functionality.md)
- [service-persistence-and-startup-reconciliation.md](features/service-persistence-and-startup-reconciliation.md)
- The `unified-node-express-portal` plan set, which exists only on `origin/single-process`

## Open questions

- Should LMApi and MemoryApi move to Bun to match everything else? Their Docker
  plans currently assume Node (Debian-slim) images. That decision belongs to
  each repository.
- Should Hermes eventually reach SourceManager as an MCP server (Streamable
  HTTP), like it does DevPlanner, instead of through REST calls?
