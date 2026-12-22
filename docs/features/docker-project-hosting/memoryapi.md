# MemoryApi Development Container Plan

**Status:** Planned

## Current state and target

MemoryApi has an incomplete Node 20 Alpine Dockerfile exposing `3000` and a
Compose file with a source bind mount. The configured SourceManager port is
`17107`; the image starts `dist/index.js` without building it, and the current
Compose stack has no persistent Tailscale identity.

Replace these with a Debian-slim Node development image and a consistent
Compose stack. Publish Windows port `17107` on all interfaces. Use
`http://<windows-host>:17107` locally and
`https://memory.<tailnet>.ts.net` remotely.

## Container changes

- Install dependencies with `npm ci` from `package-lock.json` and use a named
  `/app/node_modules` volume.
- Bind mount the repository at `/app` and run the existing hot development
  script, adjusting nodemon polling only if Docker Desktop misses host events.
- Set `PORT=17107` and ensure Express listens on all container interfaces.
- Add a lightweight `/health` endpoint for process readiness. Keep
  `/api/status` as the deeper Qdrant/Neo4j/SQLite dependency view.
- Persist `data/memory.db`, logs, reports, and any review queue data across
  container replacement.
- Configure `QDRANT_URL`, `NEO4J_URI`, `LLM_HOST`, and related credentials by
  environment/secret. Use Compose service names if those dependencies join the
  stack, otherwise use `host.docker.internal` for Windows-host services.
- Do not bake Todoist, Neo4j, or provider credentials into the image.

The sidecar proxies HTTPS 443 to `http://memoryapi:17107` and advertises
`svc:memory`.

## Scope boundary

The first stack containerizes MemoryApi only. Qdrant, Neo4j, and the model
provider remain external unless a separate data-services plan explicitly adds
them. MemoryApi may be `available` while dependency status is `degraded`; show
both rather than treating all external dependencies as container failure.

Source changes reload through nodemon. Package, lockfile, Dockerfile, Compose,
or native SQLite changes require rebuild.

## Tests

- Build on Docker Desktop and prove `sqlite3` native bindings load.
- Verify `/health`, `/api/status`, review UI, and API routes through local, LAN,
  and Tailnet URLs.
- Verify each external dependency address from inside the container and show
  degraded status when one is unavailable.
- Recreate the application container and confirm SQLite/review data persist.
- Edit TypeScript on Windows and verify reload.
- Verify source-only pull recovery and dependency-change `rebuildRequired`.
