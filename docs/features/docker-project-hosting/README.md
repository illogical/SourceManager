# Docker Project Hosting and SourceManager Portal

**Status:** Selected direction (2026-12-22), not started. It comes after Roadmap Priorities 1–4; see [ROADMAP.md](../../ROADMAP.md).

**Primary platform:** Windows 11 with Docker Desktop and native SourceManager

## Goal

Move development application lifecycle ownership out of SourceManager. Each
project runs as its own Docker Compose project with host-editable source, hot
reload, a local or private-LAN port, and one HTTPS Tailscale Service. SourceManager
becomes a read-only operations portal now and a safe repository update portal
later.

## Selected architecture

```text
Windows host
  SourceManager (native)
    -> read-only Docker status by labels
    -> local and Tailnet HTTP health probes
    -> read-only Git branch, commit, and dirty state

  project Compose stack
    application container
      -> host source bind mount
      -> container-local dependency volume
      -> development watcher / HMR
      -> published existing host port(s)
    Tailscale sidecar
      -> separate persistent node identity
      -> one shared, tag-scoped OAuth client
      -> one named HTTPS Service
```

Decisions:

- Use an application container plus an official Tailscale sidecar per project.
- Use one Tailnet HTTPS endpoint per project: `devplanner`, `lmapi`, `memory`,
  and `lmeval`.
- Keep SourceManager native on Windows. Do not give it application lifecycle
  controls or ownership of application processes.
- Publish the currently configured host ports for private-LAN access. Document
  narrow Windows Firewall rules rather than opening unrelated ports.
- Display Docker state and local/Tailnet probe results independently. Health
  checks continue to work when Docker status is unavailable.
- Display the checked-out workspace branch and commit. Label it `Workspace
  commit`; do not call it the running commit.
- Source-only pulls must be visible through the development watchers. Lockfile,
  Dockerfile, Compose, and native dependency changes set `rebuildRequired`.

## Plan set and order

1. [Shared Tailscale authentication and HTTPS](tailscale-authentication-and-https.md)
2. [DevPlanner container plan](devplanner.md)
3. [LMApi container plan](lmapi.md)
4. [MemoryApi container plan](memoryapi.md)
5. [LMEval container plan](lmeval.md)
6. [SourceManager portal simplification](sourcemanager-portal.md)

Implement and validate the applications in that order. Do not remove the
current SourceManager lifecycle model until all four local URLs and Tailnet
URLs pass from the Windows server and a second Tailnet device.

## Shared Compose contract

Every project Compose file must:

- use a unique Compose project name and stable service names
- label long-running containers with
  `io.sourcemanager.project=<repo-id>` and role `application` or `tailnet`
- bind mount the repository source into the application container
- keep `node_modules` or Bun's dependency directory in a named volume so the
  Linux container does not use host-installed dependencies
- publish only the documented application ports
- add Docker health checks for the application and Tailscale sidecar
- use `restart: unless-stopped` for long-running services
- keep credentials, Tailscale state, databases, logs, and generated output out
  of images
- pin runtime image major versions and a reviewed Tailscale version rather than
  using unqualified `latest`

The Tailnet bootstrap helper is a one-shot configuration step and is not a
third long-running service. SourceManager ignores containers labeled with role
`bootstrap`.

## Private-LAN publication

Publishing a Compose port without a host IP binds it on all Windows interfaces.
That is the selected behavior for the existing ports, but Windows Defender
Firewall must restrict inbound access to the Private profile and local subnet.
Plan one rule per project so a project can be removed independently:

```powershell
New-NetFirewallRule -DisplayName "LocalDev DevPlanner" -Direction Inbound -Action Allow -Protocol TCP -LocalPort 17103,5173 -Profile Private -RemoteAddress LocalSubnet
New-NetFirewallRule -DisplayName "LocalDev LMApi" -Direction Inbound -Action Allow -Protocol TCP -LocalPort 3111 -Profile Private -RemoteAddress LocalSubnet
New-NetFirewallRule -DisplayName "LocalDev MemoryApi" -Direction Inbound -Action Allow -Protocol TCP -LocalPort 17107 -Profile Private -RemoteAddress LocalSubnet
New-NetFirewallRule -DisplayName "LocalDev LMEval" -Direction Inbound -Action Allow -Protocol TCP -LocalPort 3200,5177 -Profile Private -RemoteAddress LocalSubnet
```

Run these commands only in an elevated PowerShell session on the Windows dev
server after confirming its network is classified Private. Do not add Public
profile or Any-remote-address rules. Tailnet clients use HTTPS 443 through the
sidecars and do not depend on these LAN rules.

## Availability model

SourceManager reports these signals without collapsing them prematurely:

| Signal | Meaning |
|---|---|
| Application container | Docker reports the expected labeled container and its state/health |
| Tailnet container | Docker reports the Tailscale sidecar and its state/health |
| Local endpoint | SourceManager received the expected HTTP response using the local health URL |
| Tailnet endpoint | SourceManager received the expected HTTP response through named HTTPS |
| Workspace Git | Branch, full SHA, short SHA, dirty state, and optional ahead/behind state of the host checkout |

The rollup is `available` only when the application container, local health,
and Tailnet health pass. It is `degraded` when only some signals pass,
`unavailable` when the application is down, and `unknown` when Docker or a
probe cannot be evaluated. A failed Tailnet probe must never hide a healthy
local application.

## Git update boundary

The later repository controls operate once per repository, not once per
service. A future Fetch/Pull workflow will:

1. reject a dirty worktree unless the user explicitly resolves it
2. fetch and perform a fast-forward-only pull
3. refresh `Workspace commit`
4. classify changed files
5. wait for local and Tailnet health recovery for source-only changes
6. report `rebuildRequired` for dependency, image, or Compose changes

It will not invoke npm/Bun start, stop, or restart commands. A future explicit
Docker rebuild control can be planned separately after the read-only portal is
proven.

## Acceptance sequence

For each project, verify:

1. `docker compose up -d` starts a healthy application and sidecar.
2. Editing a host source file changes the browser result without rebuilding.
3. A source-only `git pull --ff-only` is reflected by the watcher.
4. Existing local/private-LAN ports work from an allowed LAN device.
5. The named HTTPS URL works from a second Tailnet device, including WebSockets
   where used.
6. Restarting Docker Desktop restores application and Tailscale identities.
7. No OAuth secret appears in Git, `docker inspect`, application environment,
   or logs.
8. SourceManager shows Docker, local, Tailnet, and workspace Git signals and
   has no npm/Bun lifecycle buttons. The only container controls are the
   guarded start, stop and restart in [docker-status-and-restart.md](../docker-status-and-restart.md).

Remove a project's firewall rule with
`Remove-NetFirewallRule -DisplayName "<exact display name>"` when retiring its
LAN publication.

Live Docker, Windows Firewall, Tailnet policy, OAuth, certificate, and
cross-device validation must occur on the Windows development server. Static
review on another machine cannot prove those outcomes.
