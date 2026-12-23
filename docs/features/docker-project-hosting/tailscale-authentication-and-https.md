# Shared Tailscale Authentication and HTTPS Plan

**Status:** Planned

## Authentication decision

Create one OAuth client with only the `auth_keys` capability and permission to
assign `tag:dev-service-host`. Use it for all four development sidecars. Each
sidecar still gets its own hostname, node identity, state volume, and named
Service advertisement.

This is appropriate because all stacks share one Windows/Docker administrator
and one development trust boundary. If a project later moves to another host or
administrator, replace the shared client with a project-specific client and
tag.

## Tailnet administration

In the Tailscale admin console:

1. Define `svc:devplanner`, `svc:lmapi`, `svc:memory`, and `svc:lmeval`, each
   with client-facing endpoint `tcp:443`.
2. Create or retain this tag owner:

   ```json
   "tagOwners": {
     "tag:dev-service-host": ["autogroup:admin"]
   }
   ```

3. Create one OAuth client with `auth_keys` write scope restricted to
   `tag:dev-service-host`. Copy the client ID and secret once.
4. Auto-approve only these Service advertisements:

   ```json
   "autoApprovers": {
     "services": {
       "svc:devplanner": ["tag:dev-service-host"],
       "svc:lmapi": ["tag:dev-service-host"],
       "svc:memory": ["tag:dev-service-host"],
       "svc:lmeval": ["tag:dev-service-host"]
     }
   }
   ```

5. Grant the intended Tailnet users HTTPS access:

   ```json
   "grants": [
     {
       "src": ["autogroup:member"],
       "dst": ["svc:devplanner", "svc:lmapi", "svc:memory", "svc:lmeval"],
       "ip": ["443"]
     }
   ]
   ```

Narrow `src` to a group if not every member should access development apps.
Auto-approval authorizes advertisements; it does not grant client access.

## Secret storage

Store the credentials outside every Git repository, for example:

```text
C:\LocalDev\Secrets\tailscale\client-id
C:\LocalDev\Secrets\tailscale\client-secret
```

The secret file contains the OAuth secret with persistent, pre-authorized node
parameters:

```text
<oauth-client-secret>?ephemeral=false&preauthorized=true
```

Restrict both files to the Windows account that runs Docker Desktop. Do not put
credential values in `.env`, Compose YAML, screenshots, logs, or command-line
arguments. Each repository's untracked `.env.docker` contains only the secret
directory path and ordinary non-secret configuration.

Compose declares file-backed secrets and the Tailscale container reads them:

```yaml
secrets:
  tailscale_client_id:
    file: ${TAILSCALE_SECRET_DIR}/client-id
  tailscale_client_secret:
    file: ${TAILSCALE_SECRET_DIR}/client-secret
```

The sidecar contract is:

```yaml
environment:
  TS_CLIENT_ID: file:/run/secrets/tailscale_client_id
  TS_CLIENT_SECRET: file:/run/secrets/tailscale_client_secret
  TS_AUTH_ONCE: "true"
  TS_STATE_DIR: /var/lib/tailscale
  TS_KUBE_SECRET: ""
  TS_EXTRA_ARGS: --advertise-tags=tag:dev-service-host
  TS_ENABLE_HEALTH_CHECK: "true"
  TS_LOCAL_ADDR_PORT: 0.0.0.0:9002
```

Mount a different named volume at `/var/lib/tailscale` for each project. Loss
of that volume creates a new node identity and can require approval/cleanup.
The application container never receives either secret.

## HTTPS Service bootstrap

Use the official CLI configuration path because it configures the L7 HTTPS
endpoint, advertises it, and provisions the Tailnet certificate in one step:

```text
tailscale serve --service=svc:<project> --https=443 http://<app-service>:<port>
```

Each Compose project includes an idempotent one-shot `tailnet-bootstrap`
service that:

1. shares the sidecar network namespace and LocalAPI socket volume
2. waits for the sidecar `/healthz` endpoint
3. verifies the application health check
4. runs the project-specific `tailscale serve` command with `--yes`
5. verifies `tailscale serve status --json`
6. exits successfully, leaving Serve in background mode

Do not hand-author a reduced Service configuration by guessing the HTTPS wire
shape. Do not run host-wide `tailscale serve reset`. To replace a project
endpoint, drain and clear only its named Service, then rerun bootstrap.

## Validation and recovery

For each sidecar:

- verify its unique hostname and `tag:dev-service-host` in Machines
- verify the named Service host is approved and active in Services
- verify `tailscale serve status --json` and
  `tailscale status --json` inside the sidecar
- open `https://<project>.<tailnet>.ts.net` from a second Tailnet device
- restart the sidecar and Docker Desktop, then confirm identity and HTTPS return
- confirm no new duplicate nodes are created on ordinary restarts

Use a reviewed stable `tailscale/tailscale` tag. The implementation should
begin with the host-tested v1.98.9 line and update only after reviewing current
release notes and repeating the restart/HTTPS tests.

## Migration from host advertisements

Keep the current Windows-host advertisements active until each replacement
sidecar passes local and second-device tests. Then, for that project only:

1. drain the old Windows-host Service advertisement
2. confirm existing connections have closed
3. clear the old Windows-host configuration for that named Service
4. start/approve the sidecar advertisement
5. verify the stable URL now routes to the container host

After the consolidated endpoints work, retire `svc:devplanner-api` and
`svc:lmeval-api` from the old host and policy. Never use a host-wide Serve reset.
Keep `svc:sourcemanager` on the native Windows Tailscale host; it is not part of
the shared application-sidecar migration.

References:

- https://tailscale.com/docs/features/containers/docker/docker-params
- https://tailscale.com/docs/features/tailscale-services
- https://tailscale.com/docs/reference/tailscale-cli/serve
- https://tailscale.com/kb/1215/oauth-clients
