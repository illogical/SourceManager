# Scheduled Daily Updates

**Status:** Planned (design selected 2026-12-22, nothing implemented)
**Roadmap:** [Priority 4](../ROADMAP.md#priorities)

## Goal

Without anyone asking, tiny-tower catches up to what has been pushed to
GitHub. It doesn't need to be current to the minute: **once a day is enough**.
When a change has to go live sooner, Hermes or a person can call the update
API on demand.

## How it works

| Path | When | Who triggers it |
|---|---|---|
| Scheduled pull | Once a day at a configured local time (default `04:00`) | SourceManager's own in-process scheduler |
| Catch-up pull | At SourceManager startup, if the last scheduled run is over 24 hours old | SourceManager |
| On-demand update | Any time | Hermes, the dashboard, or a direct API call |

For each repository that opts in, the scheduled run:

1. Runs `git fetch` for the configured default branch.
2. Compares `HEAD` with the upstream branch:
   - **Up to date:** records the result and makes no changes.
   - **Behind, clean worktree:** runs the existing safe update workflow
     (fast-forward-only pull, `installMode: "auto"`, `restartMode: "auto"`,
     then a health check).
   - **Dirty worktree:** skips the repo and records why. It never stashes,
     resets, or discards changes.
   - **Diverged** (local commits not on the remote): skips the repo and
     records why.
3. Processes repositories one at a time, so installs and restarts don't
   compete for the machine.
4. Updates SourceManager's own repository last, with `restartMode: "never"`,
   because watch mode reloads it.

A failure is recorded and waits for the next day or a manual run. The
scheduler never retries in a loop.

## Configuration

Add these fields to the `data/projects.json` schema:

```json
{
  "server": {
    "autoPull": { "enabled": true, "time": "04:00" }
  },
  "repos": [
    { "id": "devplanner", "autoPull": true }
  ]
}
```

- `server.autoPull.enabled` turns the scheduler on or off. The default is off.
- `server.autoPull.time` is local 24-hour `HH:MM` on tiny-tower.
- `repos[].autoPull` opts each repository in. The default is off.

## State and visibility

- Persist the last run time and each repo's outcome in
  `data/auto-pull.json`, which is gitignored. Startup reads it to decide
  whether a catch-up run is due.
- Write each run to the existing `data/logs/runs-<date>.ndjson` with
  `trigger: "schedule"`, so it can be told apart from manual and Hermes
  updates.
- API: `GET /v1/auto-pull/status` returns the last run, the next run, and each
  repo's outcome. `POST /v1/auto-pull/run` triggers a run now.
- Dashboard: show each repo's last auto-pull result next to its card, for
  example "Up to date", "Pulled 3 commits", or "Skipped: dirty worktree".

## Why an in-process scheduler

- Nothing to configure on GitHub or in Tailscale, and no secrets stored
  outside tiny-tower.
- The catch-up check at startup covers days when tiny-tower was off or
  SourceManager wasn't running.
- A Windows Scheduled Task calling the API would work too, but it would split
  the configuration between two places.

## Relation to the Docker plan

Under [Docker project hosting](./docker-project-hosting/README.md), the same
scheduler calls the repo-scoped pull. Source-only changes reload through each
container's watcher. Dependency or Compose changes set `rebuildRequired`
instead of restarting anything.

## Alternatives considered

| Option | Why it wasn't chosen |
|---|---|
| GitHub-hosted Action that joins the tailnet (`tailscale/github-action`, `tag:ci`) | Feasible and instant, but needs a Tailscale OAuth client, a tailnet policy change, and secrets in every repo. Same-day freshness doesn't justify that setup. Revisit if near-instant deploys become important |
| Self-hosted GitHub runner on tiny-tower | GitHub advises against self-hosted runners on public repos, because pull requests from forks can run code on the machine |
| GitHub webhook | Needs a public endpoint, which SourceManager's no-Funnel policy rules out |
| Client-side `pre-push` git hook | Runs before the push reaches GitHub |
