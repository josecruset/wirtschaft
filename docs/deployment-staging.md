# Staging deployment — container-based

**Decision date:** 2026-10-14. **Target SSH alias:** `staging`.

Status: design specification only. No connection, inspection, deployment or assumption of existing Docker support has been performed.

## Approved target
- Deploy Wirtschaftsportal as containers to the server reachable from the owner's configured SSH host alias `staging`.
- Separate services: `web` (built frontend via lightweight static server), `api` (NestJS), `worker` (scheduled importer/queue runner), `db` (PostgreSQL). `migrate` is a **one-off** image/job using the same application code, not a permanently running web service.
- Prefer Docker Engine with Docker Compose v2 if available on host. Use unique project name (e.g. `wirtschaft-staging`) to avoid container/network/volume collisions with other applications.
- Hostnames, public domain, ports, existing reverse proxy (including possible Traefik), SSL setup, SSH path and container permissions remain to be discovered/approved. Do not presume `staging` resolves in public DNS.
- Keep the host independent of codebase details; build immutable tagged application images from CI, deploy a chosen tag.

## Proposed deployment files (Codex issue #3)
- `compose.yaml`: portable local development stack with profiles/configuration as required.
- `compose.staging.yaml`: staging overrides (image tags, restart policy, resource limits, healthchecks, persistent volumes, external reverse-proxy attachment if present).
- `.env.example`: names and safe placeholders only; no real credentials or keys.
- Dockerfiles for API, web, and worker (multi-stage; non-root; small runtime layers).
- `scripts/deploy-staging.sh` or equivalent documented sequence that targets configured Docker context/SSH host `staging` and safely refuses missing prerequisites; **manual invocation only** at first.
- `scripts/backup-staging.sh` and `scripts/restore-staging.sh` or documented PostgreSQL logical backup procedures that require explicit operator choices.

## Network and secrets
- Publish no PostgreSQL host ports on staging; restrict DB to internal Compose network.
- Expose only the web entrypoint/reverse proxy; keep API internal if using same-origin proxy (or explicitly scoped at `/api/v1`).
- HTTPS/TLS at an existing or new reverse proxy only after the domain and certificate provisioning are known.
- All secrets supplied by protected host environment/secrets store; no credentials in the repository, image, CI logs or Compose templates.
- Production-like cookie settings, HTTPS-only sessions, origin allowlist and CSRF policy are required before exposing logins publicly.
- Worker and API use least-privilege DB credentials where workable; migration credential separate where practical.

## Persistent state and migrations
- Database uses a named persistent volume (or managed external DB if later selected).
- Deploy steps: confirm image versions and changes -> backup verified PostgreSQL state -> run reviewed migration job once -> start/upgrade services -> check health endpoints and migrations -> smoke-test anonymous series; later login/dashboard.
- Avoid `docker compose down -v`, destructive DDL and force-reset migration commands.
- Backups stored outside the database's own volume, protected and retention-limited; test restore before production launch.
- Rollback requires preserving app images and a tested DB-compatible migration strategy; reverting image alone cannot reverse every schema change.

## Acceptance checks before first staging deploy
1. Verify `ssh staging` is configured, accessible and authorized by owner. Never copy SSH keys into Git or the assistant.
2. Discover actual OS, CPU arch, Docker/Compose versions, available RAM/disk, existing listening ports, reverse proxy, host firewall and DNS setup.
3. Choose a staging domain/path and TLS arrangement; do not allocate ports or conflict with existing projects by assumption.
4. Verify backup destination, env injection, secrets permissions and image registry access.
5. Validate `docker compose ... config` against staging override using placeholders for CI, run tests and build.
6. Obtain explicit approval to deploy. This ADR authorizes **architecture**, not remote shell access or changes.
7. Record deployed image tag/commit, deployment timestamp, health check status and rollback plan.

## Example commands (illustrative; not yet executable)
```sh
ssh staging  # Uses the owner's local SSH config; does not prove any connection here
docker compose -p wirtschaft-staging -f compose.yaml -f compose.staging.yaml config
# Actual build/push/migrate/up actions will be written and tested by Codex.
```

## Still unknown
Which SSH user/config makes `staging` reachable, remote directory, existing proxy and domain, image registry, backup policy, acceptable staging downtime, inbound ports and production environment. Ask only when preparing actual deployment, not for documentation/bootstrap.

## Identity prerequisites added by issue #8

See [the authentication operator guide](authentication.md) for separate AUTH_DB_USER/AUTH_DB_PASSWORD and AUTH_DATABASE_URL, paired migration 0005 and rollback, exact HTTPS AUTH_PUBLIC_ORIGIN, host-only Secure cookies, Origin/CSRF checks and explicitly configured TLS mail delivery. The staging template forces AUTH_MODE=https and refuses a missing origin. Memory mail is rejected in HTTPS mode; disabled mail returns uniform 503 for registration/link requests. Public stats remain anonymous. No external delivery, edge trust or staging acceptance is claimed by these local tests; deployment remains a separately authorized issue #11 task.
