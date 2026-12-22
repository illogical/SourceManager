# DevPlanner Development Container Plan

**Status:** Planned

## Current state and target

DevPlanner already has a production-oriented Dockerfile that builds the React
frontend and serves it from the Bun backend on port `17103`. Its Compose file
does not provide source hot reload and has no Tailscale sidecar.

Add a development target and Compose stack while retaining the production image
as an optional build path. The development application container runs both:

- Bun backend with watch mode on container port `17103`
- Vite frontend with HMR on container port `5173`

Publish the existing Windows ports `17103` and `5173` on all host interfaces.
Use `http://<windows-host>:5173` as the primary local/LAN URL and
`https://devplanner.<tailnet>.ts.net` as the primary remote URL.

## Container changes

- Add a multi-stage `development` target that installs backend and frontend
  dependencies but does not bake source or a frontend production build into
  the runtime layer.
- Bind mount the repository at `/app` and the configured DevPlanner workspace
  at `/workspace`.
- Use separate named dependency volumes for `/app/node_modules` and
  `/app/frontend/node_modules`.
- Run `bun run dev`; ensure both watchers bind to `0.0.0.0`.
- Preserve `DEVPLANNER_WORKSPACE=/workspace`, backup/vault mounts, and any agent
  CLI credentials as explicit opt-in mounts. Do not copy host credentials into
  the image.
- Add polling toggles for Docker Desktop only if live Windows testing shows
  filesystem events are missed.
- Add application health checks for backend `/health` and frontend `/`.

Update Vite configuration to:

- accept the Tailnet Service hostname and intended LAN hostname/IP
- proxy `/api`, `/health`, and WebSocket upgrades to `http://127.0.0.1:17103`
- let the HMR client derive `wss` and host from the browser location when the
  page is loaded through Tailnet HTTPS

The Tailscale sidecar proxies HTTPS 443 to `http://devplanner:5173`, giving one
same-origin frontend/API/WebSocket endpoint. The backend port remains published
for local API use but is not a second named Service.

## Data and dependency changes

Keep the host DevPlanner workspace authoritative and writable. Container
recreation must not delete cards, history, vault data, backups, or preferences.

Source-only changes are handled by Bun watch and Vite HMR. Changes to
`package.json`, either lockfile, the Dockerfile, or Compose configuration mark
the project as requiring a rebuild. The portal must not claim those changes are
fully active until the image/dependency volumes are refreshed.

## Tests

- Build the development and existing production targets.
- Start the stack twice to prove idempotency and stable Tailscale identity.
- Edit backend and frontend files on Windows and verify watch/HMR behavior.
- Exercise REST, SPA navigation, and WebSockets through local, LAN, and Tailnet
  URLs.
- Pull a source-only commit and verify the browser changes without rebuild.
- Change a lockfile and verify SourceManager reports `rebuildRequired`.
- Restart Docker Desktop and confirm the workspace and Tailnet URL recover.
