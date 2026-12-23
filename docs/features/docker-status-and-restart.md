# Docker Status and Guarded Container Start, Stop and Restart

**Status:** Planned (2026-12-22), not started.

**Related:** [Docker project hosting](docker-project-hosting/README.md),
[SourceManager portal simplification](docker-project-hosting/sourcemanager-portal.md)

## Goal

Show each project's Docker container state and health on its dashboard card,
next to the workspace Git status. Allow three guarded controls:

- **Start** a project whose containers are stopped.
- **Stop** a project's application container, to take the app offline.
- **Restart** a project's application container while it is running.

This amends the portal plan. Before this change, the plan said the Docker
observer "must never call start, stop, restart…". Start, stop and restart
are now allowed under the rules below. Every other container control is still out of
scope.

## Scope

In scope:

- Read-only observation:
  - `docker ps --all --filter label=io.sourcemanager.project=<id> --format {{json .}}`
  - `docker inspect <validated-id>`
- Start: `docker start <validated-id>` for the project's labeled containers
  that are in the `exited` or `created` state. The `application` container
  starts first, then the `tailnet` container if it is also stopped, so the
  project comes back with its Tailnet URL.
- Stop: `docker stop --time 10 <validated-id>`, for the `application`
  container only. The `tailnet` container keeps running, so the project keeps
  its Tailnet identity, and its Tailnet URL returns an error until the app
  starts again.
- Restart: `docker restart --time 10 <validated-id>`, for the `application`
  container only.
- Console output (read-only): `docker logs --tail <n> --timestamps
  <validated-id>` for the `application` or `tailnet` container. Agents can
  read it as well as the dashboard (see [who can do what](#who-can-do-what)).

Out of scope:

- a standalone rebuild control. Rebuilding happens only as part of a Git update,
  for services that set `docker.rebuildOnUpdate`; see the
  [README](../../README.md#docker-compose-services)
- `compose down`, and `compose up` outside that update
- `exec`
- remove
- live-streaming container logs (polling a bounded tail is enough for now)
- Tailscale sidecar troubleshooting (see [deferred](#deferred-tailnet-sidecar-refresh-and-troubleshooting))

### What start can't recover

`docker start` only works on containers that still exist. After
`docker compose down`, or before the stack has ever come up, there's nothing
to start. The card shows **No containers**, and the stack has to be brought
up by hand on tiny-tower.

## Can ship before the portal migration

The observer and the controls only need containers that carry the
`io.sourcemanager.project` label. They don't depend on retiring
`ProcessManager`. They can land on the current dashboard as soon as the first
stack, DevPlanner, runs under Compose. A repo with no labeled containers shows
**No containers** and no control buttons.

## Backend design

### Docker observer: `src/services/docker.ts`

- Add `spawnDocker(args, timeoutMs)`, modeled on `spawnGit` in
  [src/services/git.ts](../../src/services/git.ts):
  - fixed argument arrays only, with no shell and no interpolated strings
  - bounded timeout and output size
- Cache results briefly (about 5s) so the 10s dashboard poll and API callers
  don't spawn `docker` repeatedly. Clear a repo's cache entry after any
  action on it.
- Validate each container ID that `docker ps` returns (hex, expected length)
  before passing it to `inspect`, `start`, `stop` or `restart`.
- For each container, return the `ContainerStatus` shape from the portal plan:
  - `role` (`application` or `tailnet`)
  - `state` (running, exited, created, restarting, …)
  - `health` (healthy, unhealthy, starting, none)
  - `image`
  - `startedAt`
- Skip containers whose role is `bootstrap`.
- If the CLI is missing, the engine is offline or a call times out, set
  `containers: null` and `docker: "unavailable"`. Git and HTTP checks must
  still run and report normally.

### Action safety rules

These rules apply to start, stop and restart.

1. **Re-resolve by label at request time.** Query `docker ps` by the repo's
   label again, and act only on IDs Docker returns for that repo. Never take
   a container ID or name from the request body.
2. **Expected state and match count.**
   - Start needs exactly one `application` container, in `exited` or
     `created` state. It also starts a `tailnet` container if that one is
     stopped.
   - Stop and restart need exactly one `application` container, in `running`
     state.
   - Otherwise reject with `409` and say why, for example "already running".
3. **Per-repo lock and cooldown.** Allow one action in flight per repo, and
   enforce a cooldown of about 30s after it finishes. All three actions
   share them. Reject any request during the lock or cooldown with `409`.
4. **Audit.** Record who did what to which container, when, the outcome and
   the duration. `runLogger` currently stores service-scoped `RunReport` and
   `LifecycleRunReport` entries. Add a repo-scoped `ContainerActionReport`
   type, or a sibling logger, rather than overloading those.
5. **Auth.** These routes need the full-access token; see
   [who can do what](#who-can-do-what).

### Who can do what

Agents such as Hermes don't get container controls for now. Start, stop and
restart are dashboard actions. Agents *can* read console output, because
that's what helps them troubleshoot after a pull.

| Capability | Dashboard | Agents |
|---|---|---|
| Docker status on `GET /v1/repos` | Yes | Yes |
| Console output | Yes | Yes |
| Start, stop, restart | Yes | No |
| Git update (pull, plus rebuild of services that opted in) | Yes | Yes, but no forced rebuild. This is the main thing agents need; see [Priority 3](../ROADMAP.md#priority-3-hermes-integration) |

This relies on the scoped agent token added in Roadmap Priority 3
([agent token](../ROADMAP.md#agent-token)):

- `SOURCEMANAGER_TOKEN` stays the full-access token that the dashboard uses.
- `SOURCEMANAGER_AGENT_TOKEN`, used by Hermes, is allowed on Docker status and
  console output. It gets `403` on the container action routes.
- When this lands, add the console output route to
  [agent-instructions.md](../agent-instructions.md), but not the action
  routes.

### Console output

`GET /v1/repos/:repoId/containers/logs?role=application&tail=200`

- `role` is `application` (the default) or `tailnet`. The container is
  resolved by label, the same as for actions, and never by an ID from the
  request.
- `tail` defaults to 200 and is capped at 1000. An optional `since`, such as
  `10m` or an ISO time, narrows the window, which helps an agent read only
  what came after its pull.
- Bound the command's time and output size. Return the lines with their Docker
  timestamps and the stream they came from (stdout or stderr), plus a
  `truncated` flag.
- Don't write the output to SourceManager's own logs, and don't cache it on
  disk. App output can contain secrets. Access depends on the token alone,
  because redacting secrets reliably isn't possible.
- The dashboard shows it in a collapsible **Console** panel on the card. The
  panel refreshes while open, and can switch between the app and Tailscale
  containers. The Tailscale view is also the first step toward the
  [deferred troubleshooting](#deferred-tailnet-sidecar-refresh-and-troubleshooting).

Expected agent flow after pushing to GitHub:

1. Call the Git update route for the repo.
2. Poll `GET /v1/repos/:repoId` until local and Tailnet health pass.
3. If health doesn't recover, read console output with `since` set to the
   pull time, and report or fix the error in the next push.

### Routes

In [src/routes/repos.ts](../../src/routes/repos.ts):

- `GET /v1/repos` and the repo detail route add `containers` and a `docker`
  availability field.
- New routes:
  - `POST /v1/repos/:repoId/containers/start`
  - `POST /v1/repos/:repoId/containers/stop`
  - `POST /v1/repos/:repoId/containers/restart`
  - `GET /v1/repos/:repoId/containers/logs`
- Action responses:
  - `202` with the audit entry ID
  - `404` for an unknown repo
  - `409` for wrong state, no unique container, the lock or the cooldown
  - `403` when called with the agent token
  - `503` when Docker is unavailable

Document the new routes in [docs/openapi.yaml](../openapi.yaml).

### What restart does not fix

`docker restart` and `docker start` reuse the existing container. They don't
re-read the Compose file, rebuild the image or reinstall dependencies. After a
pull that sets `rebuildRequired` (lockfile, Dockerfile or Compose changes),
neither one is enough. The Git update rebuilds services that set
`docker.rebuildOnUpdate`. For the others, the card should keep showing
**Rebuild required** and say that the rebuild is done by hand.

## Dashboard design

Each project card gets:

- **Application** and **Tailnet** container badges showing state and health.
  Reuse the badge pattern in
  [LifecycleBadge.tsx](../../frontend/src/components/LifecycleBadge.tsx).
- Workspace Git info: branch, short SHA, dirty indicator and commit subject.
  This sits next to the Docker badges, so you can see at a glance which
  commit is checked out and whether its container is healthy.
- Controls that use
  [ActionButton.tsx](../../frontend/src/components/ActionButton.tsx), the
  same way today's service cards pair a start/stop toggle with Restart:
  - **Start** when the application container is exited or created. It doesn't
    ask for confirmation.
  - **Stop** and **Restart** when it is running. Both ask for confirmation,
    because they interrupt a working app. The Stop confirmation says the app
    stays stopped, even across Docker Desktop restarts, until someone clicks
    Start.
  - All disabled when there's no application container, an action is in
    flight, the cooldown is running or Docker is unavailable.
- After an action, the existing 10s poll shows the health badge moving through
  `starting` to `healthy`. Use a toast for success and for failure.
- When Docker is unavailable, show an explanatory **Docker unavailable** state.
  Local and Tailnet reachability badges stay visible.

Add the new types to `frontend/src/api/types.ts`, and add `startContainers`,
`stopContainer` and `restartContainer` calls to `frontend/src/api/client.ts`.

The card layout depends on the upcoming dashboard review. The data and
controls above are the requirement, not the exact placement.

## Windows notes

- SourceManager runs natively on tiny-tower and calls `docker.exe`. Its
  account must reach the Docker Desktop engine without elevation. That
  usually means membership in the `docker-users` group. Verify this under
  the Scheduled Task account, not only in an interactive shell.
- When Docker Desktop isn't running, the CLI errors or hangs. The timeout
  covers that case, and it maps to `unavailable`.
- Containers use `restart: unless-stopped`. After a **Stop** from the
  dashboard, or a manual `docker stop`, they stay stopped through a Docker
  Desktop restart or a reboot of tiny-tower. **Start** is how they come back.

## Effort estimate

| Piece | Size |
|---|---|
| Observer service, types, `GET` route fields, tests | Small (about 1 day) |
| Start, stop and restart routes, shared lock and cooldown, audit report, tests | Small |
| Console output route and its agent-scope rules, tests | Small |
| Console panel on the card | Small |
| Card badges and Start/Stop/Restart controls, UI tests | Small to medium, depending on the dashboard review |

Each action after the first adds little work. All three share the same
lookup, lock, audit and route handling.

## Tests

- Observer cases:
  - healthy
  - unhealthy
  - exited
  - missing label
  - duplicate role
  - `bootstrap` role ignored
  - timeout
  - malformed JSON
  - CLI missing
  - engine offline
- Start cases:
  - exited app with the sidecar running
  - both containers exited
  - app already running (`409`)
  - no containers
- Stop cases:
  - success, with the sidecar left running
  - app already stopped (`409`)
- Restart cases:
  - success
  - app not running (`409`)
  - zero or more than one `application` matches
- Console output cases:
  - tail cap enforced
  - `since` filter
  - stderr lines labeled
  - output truncated at the size cap
  - `tailnet` role
  - no container for the role (`404`)
- Token scope cases:
  - the agent token can read Docker status and console output
  - the agent token gets `403` on start, stop and restart
  - the full token can do everything
- Shared cases:
  - unknown repo
  - lock held
  - cooldown active
  - Docker unavailable
  - unauthenticated request
- UI cases: badge rendering for each state, Start shown when stopped and
  Stop/Restart shown when running, confirmation for Stop and Restart only, and
  the disabled conditions.
- Manual check on tiny-tower, from a second Tailnet device:
  1. Stop DevPlanner's stack by hand with `docker compose stop`.
  2. Click Start, and check that the app and its Tailnet URL recover.
  3. Click Restart, and check that health recovers.
  4. Click Stop. Check that the app goes down, the sidecar stays up, and the
     app is still stopped after restarting Docker Desktop. Then click Start.
  5. Check that every action is in the audit log.
  6. As Hermes, push a change that breaks startup, then call the update route
     and read console output. Check that the error is visible.

## Open questions

- Should the dashboard **offer** a restart when health doesn't recover after
  a source-only pull? It shouldn't restart automatically.

## Deferred: Tailnet sidecar refresh and troubleshooting

A one-click way to refresh or diagnose a project's Tailscale connection would
be useful. It's expected to be an edge case, though, so it isn't planned yet.

How separate the sidecar is: each project's Tailscale sidecar is its own
container, with its own Tailnet node identity. The app container doesn't need
it to serve locally, but the project's Tailnet URL depends on it. That makes a
sidecar-only action possible without touching the app.

Ideas to plan later:

- Restart only the `tailnet` container. Expect a brief drop in the Tailnet URL.
- Show the read-only `tailscale status` output from inside the sidecar. This
  needs a narrowly scoped, fixed-argument `docker exec`, which is otherwise out
  of scope.
- Add a "Recheck Tailnet" button that reruns the Tailnet health probe right
  away.

Until then, Start brings a stopped sidecar back as part of starting the
project.
