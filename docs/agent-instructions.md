---
title: SourceManager — AI Agent Test Instructions
type: guide
---

# SourceManager API — Agent Test Instructions

You are testing the SourceManager API: a Bun/Elysia HTTP service that manages Git operations
and server process lifecycle for web applications running on a Windows dev machine.

## Connection details

| Setting | Value |
|---------|-------|
| Base URL | `<BASE_URL>` (e.g. `http://192.168.x.x:17106` or Tailscale IP) |
| Auth header | `X-DevServer-Token: <API_TOKEN>` (the agent token covers every step here) |
| OpenAPI spec | `GET <BASE_URL>/swagger/json` |
| Swagger UI | `GET <BASE_URL>/swagger` |

Fetch `/swagger/json` first. Use it as your reference for all request and response shapes
throughout this session.

---

## Hermes quick start

Hermes is SourceManager's first agent client. Its job is to make a pushed
change go live on tiny-tower.

| Setting | Value |
|---------|-------|
| Base URL | `https://sourcemanager.<tailnet>.ts.net` (named Tailscale Service, HTTPS 443) |
| Auth header | `X-DevServer-Token: <AGENT_TOKEN>` on every `/v1/*` call. This is `SOURCEMANAGER_AGENT_TOKEN`, never the full-access token |
| Network requirement | Hermes's device needs a tailnet grant to `svc:sourcemanager:443` |

The agent token allows only these routes:

| Route | Use |
|-------|-----|
| `GET /v1/repos` | List repos, services and lifecycle state |
| `GET /v1/repos/:repoId` | One repo |
| `GET /v1/repos/:repoId/services/:serviceId` | One service's status |
| `GET /v1/repos/:repoId/services/:serviceId/logs?n=5` | Recent runs for a service |
| `POST /v1/repos/:repoId/update` | Pull a repo once, then refresh all its services. **Use this one** |
| `POST /v1/repos/:repoId/services/:serviceId/update` | Same workflow for a single service. Will be removed with Docker hosting |

Any other `/v1` route returns `403`. `GET /health` needs no token.

Typical flow after a push:

1. `GET /health` to confirm SourceManager is up. `buildTag` is the commit it is
   running.
2. `GET /v1/repos` to find the `repoId`.
3. Make a dry run first: `POST /v1/repos/:repoId/update` with body
   `{"dryRun": true}`. A dirty worktree shows up here as a failed `precheck`
   step. Fetch, checkout and pull problems only show up in the real run.
4. Run the real update with body `{}`. For a long install, send
   `{"background": true}` instead. That returns `202` with a `runId`; poll each
   service's `/logs?n=5` until an entry with that `runId` has a `reason` other
   than `background run accepted — in progress`.
5. Read the result. HTTP `200` means the workflow ran, not that it succeeded:
   - `updated: true` means new commits were pulled. `false` with reason
     `Already up to date` is also fine; any other reason explains the failure.
   - The top-level `healthStatus` is `pass` only when every service is healthy.
     Check `services[]` to see which one failed.

Docker services (those with a `docker` field, such as MemoryApi) deploy by
rebuilding their container:

- Always send `{"background": true}`, because a build can take minutes.
- Read each service's `restartRun`. `success` means the new code is live.
  `failure` means the build failed and `reason` holds the end of its output;
  the old container may still be running.
- `skipped` means nothing was rebuilt, and `reason` says why. Production is
  usually deployed by hand; tell the user the pull is done and pass on the command.
- `409` means an update is already running for that repo. Wait for it to finish.
- After you push a fix for a failed build, call the update route again.

Rules for Hermes:

- Never force or discard changes. If the worktree is dirty, report it and stop.
- A `403` means the action is not allowed. Report it; don't look for another way
  to do it.
- Don't send `restartMode: "always"`; the agent token gets `403`. The default,
  `auto`, restarts a service only if its health check fails after the pull. That
  also starts a service someone stopped on purpose, so send `"never"` if the
  services should be left alone.
- When updating SourceManager itself, use `restartMode: "never"`; its watch
  mode restarts it.

---

## Phase 1 — Smoke test

Run these steps in order. Report the full response body and HTTP status for each before
proceeding to the next.

### 1.1 — Liveness

```
GET /health
(no auth header)
```

**Expect:** HTTP 200, body `{"status":"ok","version":"1.0.0","buildTag":"<commit>","uptimeMs":<number>}`

---

### 1.2 — Auth enforcement

```
GET /v1/repos
(no auth header)
```

**Expect:** HTTP 401

```
GET /v1/repos
X-DevServer-Token: <API_TOKEN>
```

**Expect:** HTTP 200, body contains a `repos` array with at least one entry.
Report each repo's `id`, and the `id`, `port` and `lifecycle.state` of its services. Use
SourceManager's own repo and service ids as `<REPO_ID>` and `<SERVICE_ID>` below.

---

### 1.3 — Repo detail

```
GET /v1/repos/<REPO_ID>
X-DevServer-Token: <API_TOKEN>
```

**Expect:** HTTP 200. Report the full response body.
Verify `repoPath` points to a real path on the dev machine.

---

### 1.4 — Dry run update (safe — no mutations)

```
POST /v1/repos/<REPO_ID>/update
X-DevServer-Token: <API_TOKEN>
Content-Type: application/json

{"dryRun": true}
```

**Expect:** HTTP 200. Verify all of the following before continuing:

- `dryRun` is `true`
- `steps[0]` is `precheck` with `status: "success"` and message `"Working tree is clean"`
  - If precheck has `status: "failure"`, stop and report the full `message` — the working
    tree has uncommitted changes that must be resolved before any real update can run.
- All other steps have `status: "skipped"`
- `updated` is `false`
- `installRun.status` and `restartRun.status` are `"skipped"` for every entry in `services`
- A `runId` (UUID) is present

---

### 1.5 — Run log

```
GET /v1/repos/<REPO_ID>/services/<SERVICE_ID>/logs
X-DevServer-Token: <API_TOKEN>
```

**Expect:** HTTP 200. Verify the dry run from step 1.4 appears in the `logs` array,
identified by matching `runId`. Report the `healthStatus` and `updated` values.

---

**Phase 1 complete.** Report a pass/fail summary before proceeding to Phase 2.

---

## Phase 2 — Branch pull workflow

This phase tests the primary development workflow: pulling a feature branch that was
created and pushed from a client machine, so the dev server reflects the latest changes.

> **How self-update works in dev mode:**
> SourceManager runs with `bun run --watch`, which monitors source files for changes.
> When a git pull lands new source files, Bun's watch daemon detects the change and
> restarts the server automatically — no explicit restart API call is needed.
> The update workflow's health check step confirms the server came back up on its own.
> Use `restartMode: "never"` for SourceManager self-updates.

### 2.1 — Pull the default branch

Before testing a feature branch, confirm a clean pull of the default branch works end-to-end.

```
POST /v1/repos/<REPO_ID>/update
X-DevServer-Token: <API_TOKEN>
Content-Type: application/json

{
  "installMode": "auto",
  "restartMode": "never"
}
```

**Expect:** HTTP 200. Report:
- `updated` — `true` if new commits were pulled, `false` if already up to date (both are valid)
- `reason` — the human-readable outcome message
- Each step in `steps` and its `status`
- `healthStatus` — must be `"pass"` for the test to be considered successful

If `healthStatus` is `"fail"`, report the `health` step's `message` and stop.

---

### 2.2 — Pull a specific feature branch

This is the core scenario: the dev machine checks out and pulls a branch that was created
and pushed from the client side.

```
POST /v1/repos/<REPO_ID>/update
X-DevServer-Token: <API_TOKEN>
Content-Type: application/json

{
  "branch": "<BRANCH_NAME>",
  "installMode": "auto",
  "restartMode": "never"
}
```

Replace `<BRANCH_NAME>` with the name of the branch that was pushed from the client machine.

**Expect:** HTTP 200. Verify:
- `branch` in the response matches `<BRANCH_NAME>`
- `steps` contains `checkout` with `status: "success"` and message confirming the branch name
- `steps` contains `pull` with `status: "success"`
- `updated` is `true` (new commits were pulled)
- If `installMode` was `"auto"` and dependency files changed, `installRun.status` is `"success"`;
  otherwise it is `"skipped"` (see each entry in `services`)
- `healthStatus` is `"pass"`

---

### 2.3 — Verify the server restarted with the new code

After a successful pull in dev mode, Bun's `--watch` restarts the process automatically.
Confirm the new version is serving:

```
GET /health
(no auth header)
```

**Expect:** HTTP 200, with `buildTag` matching the commit that was pulled. If only files
outside the watched source changed, there is no restart and `buildTag` stays the same.

Optionally, check process state:

```
GET /v1/repos/<REPO_ID>
X-DevServer-Token: <API_TOKEN>
```

Report `lifecycle.state` for the service. `uptimeMs` on `/health` lower than in Phase 1 also
shows the restart.

---

### 2.4 — Return to the default branch (cleanup)

After the feature branch test, restore the dev machine to the default branch:

```
POST /v1/repos/<REPO_ID>/update
X-DevServer-Token: <API_TOKEN>
Content-Type: application/json

{
  "branch": "master",
  "installMode": "auto",
  "restartMode": "never"
}
```

**Expect:** HTTP 200, `healthStatus: "pass"`.

---

## Phase 2 complete — report

Summarise the following:

| Check | Result |
|-------|--------|
| Phase 1 all steps passed | |
| Default branch pull succeeded | |
| Feature branch checkout and pull succeeded | |
| `updated: true` on the feature branch pull | |
| `healthStatus: "pass"` after feature branch pull | |
| Server confirmed running after auto-restart | |
| Returned to default branch successfully | |

If any step produced an unexpected result, include the full response body, HTTP status code,
and the step `message` from the failing step in your report.

---

## Reference — update request fields

| Field | Type | Default | Notes |
|-------|------|---------|-------|
| `branch` | string | repo's `defaultBranch` | Must match `/^[\w./-]+$/` — no spaces or shell characters |
| `installMode` | `auto` \| `always` \| `never` | `auto` | `auto` installs only when lockfile or `package.json` changed |
| `restartMode` | `auto` \| `always` \| `never` | `auto` | Use `never` for SourceManager self-updates (watch mode restarts automatically). `always` needs the full token |
| `dryRun` | boolean | `false` | Runs precheck only; skips all mutations |
| `background` | boolean | `false` | Returns `202` after the precheck and finishes in the background; poll the service logs |

## Reference — step names and what they mean

| Step | What it does | Failure means |
|------|-------------|---------------|
| `precheck` | `git status --porcelain` | Working tree has uncommitted changes — must be resolved manually |
| `fetch` | `git fetch origin` | Cannot reach the remote (network/auth issue) |
| `checkout` | `git checkout <branch>` | Branch doesn't exist or name is invalid |
| `pull` | `git pull --ff-only origin <branch>` | Merge conflict or diverged history |
| `depCheck` | Diff `ORIG_HEAD..HEAD` for lockfile changes | (informational — never fails) |
| `install` | Runs package manager install | Install command exited non-zero |
| `restart` | Kills and restarts the project process | Process could not be stopped or started |
| `health` | HTTP GET to `healthUrl` with 5 s timeout | Service not responding or returned non-2xx |
| `health-retry` | Re-checks health after auto-restart | Service still not healthy after restart |
