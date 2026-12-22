# SourceManager Docker Status Portal Plan

**Status:** Planned

## Goal

Remove application process ownership from SourceManager. Keep it as a native,
token-protected Windows portal that reports repository state, read-only Docker
state, and browser reachability. Preserve a safe path to repository Fetch/Pull
controls without reintroducing npm/Bun lifecycle management.

SourceManager itself remains native and is shown as portal/system health, not
as a managed project container.

## Simplified configuration

Replace the nested process-oriented `services` schema with one project entry:

```json
{
  "server": {
    "frontendPort": 17116,
    "allowedIps": []
  },
  "repos": [
    {
      "id": "devplanner",
      "displayName": "DevPlanner",
      "repoPath": "DevPlanner",
      "defaultBranch": "main",
      "tags": ["bun", "react"],
      "local": {
        "url": "http://tiny-tower:5173",
        "healthUrl": "http://127.0.0.1:5173/health"
      },
      "tailnet": {
        "url": "https://devplanner.<tailnet>.ts.net",
        "healthUrl": "https://devplanner.<tailnet>.ts.net/health"
      }
    }
  ]
}
```

Use full URLs so SourceManager does not reconstruct DNS, protocols, or ports.
The fixed Docker discovery label is `io.sourcemanager.project=<repo.id>`, so
container names and Compose paths do not enter the schema.

Remove per-service fields: package manager, script, install command, port,
health mode, service allowlist, lifecycle state, PID/command, and desired
Tailscale configuration. Retain the global API token, global IP allowlist,
workspace containment, relative repository paths, and branch validation.

Migrate `projects.localdev.example.json` to four project entries. Collapse
DevPlanner and LMEval frontend/backend pairs into one card each, and omit the
SourceManager self-entry.

The planned endpoint map is:

| Project | Primary local/LAN URL | Local health | Tailnet URL and health |
|---|---|---|---|
| DevPlanner | `http://tiny-tower:5173` | `http://127.0.0.1:5173/health` | `https://devplanner.<tailnet>.ts.net` plus `/health` |
| LMApi | `http://tiny-tower:3111` | `http://127.0.0.1:3111/health` | `https://lmapi.<tailnet>.ts.net` plus `/health` |
| MemoryApi | `http://tiny-tower:17107` | `http://127.0.0.1:17107/health` | `https://memory.<tailnet>.ts.net` plus `/health` |
| LMEval | `http://tiny-tower:5177` | `http://127.0.0.1:5177/api/eval/health` | `https://lmeval.<tailnet>.ts.net/api/eval/health` |

Replace `<tailnet>` with the actual MagicDNS tailnet name in the local config,
not in the committed generic example.

## Read-only status services

### Docker observation

Add a read-only Docker observer that invokes fixed argument arrays:

```text
docker ps --all --filter label=io.sourcemanager.project=<id> --format {{json .}}
docker inspect <validated-container-id> ...
```

It may read state, health, image, creation/start time, and the role label. It
must never call start, stop, exec, compose up/down, remove, or build. The only
exceptions are guarded start, stop and restart of a project's labeled
containers, defined in [Docker status and guarded container start, stop and restart](../docker-status-and-restart.md).
Validate IDs returned by Docker before passing them to a second command. Bound
command time and output size, cache briefly, and return `unavailable` when the
CLI/engine is absent. HTTP and Git checks must continue in that case.

### Endpoint probes

Probe local and Tailnet health URLs independently with short timeouts and
bounded concurrency. Record status code, duration, checked time, and a safe
error category. Never return response bodies or secrets. Treat redirects as a
configured policy, not implicitly healthy.

### Git workspace status

Read the host checkout with safe argument arrays and report:

- current branch or detached HEAD
- full and short commit SHA
- dirty/clean state
- commit subject and timestamp
- optional upstream ahead/behind counts when an upstream ref is already known

Do not fetch during an ordinary dashboard refresh. Label this data `Workspace
commit`, reflecting the user's selected semantics.

### API response

Replace process lifecycle data with:

```ts
interface ProjectStatus {
  id: string
  displayName: string
  endpoints: {
    local: EndpointStatus
    tailnet: EndpointStatus
  }
  containers: ContainerStatus[] | null
  git: WorkspaceGitStatus
  availability: "available" | "degraded" | "unavailable" | "unknown"
  rebuildRequired: boolean
}
```

The existing authenticated `GET /v1/repos` and repo detail routes may retain
their paths but return the new project shape. Remove lifecycle and Tailscale
toggle routes. Keep recent operational logs only for SourceManager's own probe
and future Git operations, not child-process output.

## Dashboard changes

Replace each service card and lifecycle controls with one project card showing:

- Open Tailnet button as the primary action
- Open Local button as the secondary action
- separate Application container and Tailnet container badges
- separate Local and Tailnet reachability badges with last-check time
- workspace branch, short SHA, dirty indicator, and commit subject
- `Rebuild required` warning when applicable
- a **Start** control (when stopped), or confirmed **Stop** and **Restart**
  controls (when running), for the project's containers (see
  [docker-status-and-restart.md](../docker-status-and-restart.md))
- explanatory `Docker unavailable` state without hiding endpoint health

Remove the process-based Start, Stop, Restart, Update Service, PID, uptime,
package script, and Tailnet On/Off controls. The container Start, Stop and
Restart controls above replace the process controls. Keep manual refresh and the existing ten-second status
poll, avoiding overlapping polls.

## Process-management retirement

After all four Docker stacks are validated:

- remove `ProcessManager`, detached runner/state reconciliation, PID/port
  ownership, package-manager detection, install/restart workflow, lifecycle
  routes, and service output UI/API
- remove SourceManager-owned Tailscale advertisement controls for projects
- remove persisted application lifecycle state while preserving unrelated logs
  and configuration through a documented migration/backup step
- revise README and `docs/SPECIFICATION.md` from lifecycle manager to project
  status and Git update portal
- retain only code needed for SourceManager's own native startup/shutdown

Do not delete historical feature documents. Mark superseded lifecycle documents
and link them to this plan when implementation begins.

## Future repository controls

Add Fetch and Pull at repository scope only after the read-only portal ships.
The safe pull workflow keeps clean-tree, branch validation, and fast-forward
only protections, then classifies changed files:

- source-only: wait for hot reload and health recovery
- manifest/lockfile/Dockerfile/Compose: set `rebuildRequired`
- failed health recovery: show the new workspace commit plus degraded status;
  do not automatically manipulate containers in v1

This creates a later extension point for an explicit Docker rebuild action
without coupling Git operations to package-manager processes.

## Tests and rollout

- Schema migration tests reject obsolete process fields with actionable errors
  or migrate them through a one-time documented conversion.
- Docker observer tests cover healthy, unhealthy, exited, missing label,
  duplicate role, timeout, malformed JSON, CLI missing, and engine offline.
- Probe tests cover success, timeout, DNS/TLS failure, redirects, and one
  endpoint passing while the other fails.
- Git tests cover clean/dirty, detached HEAD, no upstream, ahead/behind, and
  paths outside the configured workspace.
- Route and UI tests cover the new response shape and removal of controls.
- On Windows, validate Docker Desktop CLI access without elevated privileges,
  local/LAN URLs, and all four Tailnet URLs from a second device.
- Roll out project by project. Keep the old lifecycle code available but hidden
  behind a temporary migration flag until all four stacks pass, then remove it
  in a separate reviewed change.
