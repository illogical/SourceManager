# LMEval Development Container Plan

**Status:** Planned

## Current state and target

LMEval has a Vite frontend on `5177` and a Hono evaluation backend on `3200`.
It has no Docker assets. The combined `dev` script backgrounds the backend and
does not provide backend watch mode.

Add a Bun development image and Compose stack that supervises both processes.
Publish Windows ports `5177` and `3200` on all interfaces. Use
`http://<windows-host>:5177` locally and
`https://lmeval.<tailnet>.ts.net` remotely.

## Container changes

- Add `.dockerignore`, a development Dockerfile, and Compose configuration.
- Replace shell backgrounding with `concurrently` or an equivalent explicit
  supervisor.
- Run the backend with Bun watch and Vite with `--host 0.0.0.0 --port 5177`.
- Bind mount the repository at `/app`; keep dependencies in a named volume.
- Persist the `data/` directory, including its optional nested Git repository,
  prompts, sessions, and evaluation results.
- Set backend `LMAPI_BASE_URL=http://host.docker.internal:3111` by default for
  the separately published LMApi stack. Keep it configurable.
- Add Docker health checks for `/api/eval/health` and the Vite root.

Update Vite to:

- proxy `/api/eval` and `/ws/eval` to the backend container port
- proxy `/lmapi` to the configured LMApi address
- bind on all interfaces and allow the Tailnet/LAN hostnames
- derive WebSocket protocol and host from the page so Tailnet HTTPS uses `wss`

The sidecar proxies HTTPS 443 to `http://lmeval:5177` and advertises
`svc:lmeval`. The API and WebSocket remain same-origin behind Vite; there is no
second `svc:lmeval-api` endpoint.

## Data and dependency changes

Do not overwrite or initialize the optional nested `data/.git` repository as a
container startup side effect. Preserve its ownership and host visibility.

Source-only frontend/backend changes use HMR/watch. Changes to either lockfile,
package manifest, Dockerfile, Compose, or native dependency require rebuild.
If LMApi is down, distinguish `LMEval available` from `LMApi dependency
unavailable`.

## Tests

- Verify frontend, backend health, evaluation routes, and WebSockets through
  local, LAN, and Tailnet URLs.
- Verify LMEval can reach LMApi through `host.docker.internal:3111`.
- Edit frontend and backend files on Windows and confirm HMR/restart behavior.
- Recreate containers and verify all `data/` content and nested Git history
  remain intact.
- Pull a source-only commit and verify the browser updates.
- Verify lockfile changes result in `rebuildRequired`.
