# LMApi Development Container Plan

**Status:** Planned

## Current state and target

LMApi is a Node/TypeScript Express and Socket.IO application on port `3111`.
It has no Docker assets and its current `npm run dev` uses `ts-node` without
watch mode.

Add a Debian-slim Node development image and Compose stack. Avoid Alpine for
the first implementation because `better-sqlite3` is a native dependency.
Publish Windows port `3111` on all interfaces. Use
`http://<windows-host>:3111` locally and
`https://lmapi.<tailnet>.ts.net` remotely.

## Container changes

- Add `.dockerignore`, a development Dockerfile, and Compose configuration.
- Add `tsx` as a development dependency and a `hot` script using
  `tsx watch src/app.ts`.
- Bind mount the repository at `/app` and use a named volume for
  `/app/node_modules`.
- Persist `data/history.db`, WAL files, logs, and reports through explicit host
  bind mounts or named data volumes. Prefer host-visible project data where it
  is already part of the development workflow.
- Ensure Express listens on all container interfaces and add a Docker health
  check against `/health`.
- Preserve same-origin static dashboards and Socket.IO; verify WebSocket
  upgrades through Tailscale HTTPS.
- Label the application and Tailscale containers using the shared portal
  contract.

LMApi's configured Ollama/LM Studio servers run outside this Compose project.
Replace container-invalid `localhost` targets with configurable URLs using
`host.docker.internal`, and document that those host services must accept the
Docker Desktop connection. Keep server definitions and model-provider secrets
outside the image.

The sidecar proxies HTTPS 443 to `http://lmapi:3111` and advertises
`svc:lmapi`.

## Data and dependency changes

The SQLite path must remain durable across container replacement and retain
WAL compatibility. Stop the application cleanly before changing volume
ownership or copying the database.

Source-only changes restart `tsx watch`. Changes to `package.json`,
`package-lock.json`, Dockerfile, Compose, or native modules require a rebuild
and dependency-volume refresh.

## Tests

- Build on Docker Desktop and prove `better-sqlite3` loads.
- Verify database migration, existing history, and WAL persistence after
  container recreation.
- Verify `/health`, Swagger, dashboards, REST/OpenAI-compatible routes, and
  Socket.IO through local, LAN, and Tailnet URLs.
- Verify configured host Ollama/LM Studio endpoints from inside the container.
- Edit TypeScript on Windows and confirm the server restarts and recovers.
- Pull a source-only commit and verify health returns without rebuild.
- Verify dependency changes produce `rebuildRequired` in SourceManager.
