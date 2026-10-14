# Bootstrap operations and manual staging procedure

This procedure was prepared in issue #3 and updated for the issue #4 database foundation; it has not been executed on staging. The target is the owner's **SSH alias** `staging` (`ssh staging`), not a public DNS name. Use the alias's configured SSH user without overriding it; root access is not a prerequisite. Deployment requires separate explicit authorization. No automated deploy script/workflow is installed.

## Local and CI verification

Run the README commands. Validate the staging overlay **without contacting any host**, using the committed non-secret test fixture:

```sh
docker compose --env-file .env.compose-test -f compose.yaml -f compose.staging.yaml config --quiet
```

The overlay removes build configuration, requires chosen image/port inputs, runs application containers without root/capabilities on read-only filesystems and publishes only web on loopback. PostgreSQL remains internal on durable named storage. Resource limits are conservative starting values to review against actual host capacity. Neither the fixture nor the limits are approved staging settings.

## Prerequisites for a future operator-authorized deployment

1. Inspect the authorized host: OS/architecture, available capacity, Docker/Compose versions, effective SSH user and required Docker permissions, existing applications, listening ports, firewall, reverse proxy and TLS. Compose 2.24.4+ is required. Do not replace another application's proxy or select a port by assumption.
2. Select an absolute remote directory, unique project name, private registry namespace, full commit-SHA image tag, loopback web port and protected backup directory. Confirm registry access without putting credentials in Git or shell history. Configure HTTPS proxying to the selected loopback port separately, after domain/certificate decisions.
3. Prepare a host-only `.env` (mode 600) with URL-safe DB password, DB name/user, `IMAGE_PREFIX`, `IMAGE_TAG` and `STAGING_WEB_PORT`. Keep it outside source control and restrict Docker access (environment credentials are visible to Docker administrators). Establish separate least-privilege DB roles before sensitive data or authentication. This bootstrap does not claim that production security gate is met.
4. Verify backup permissions/retention and a restore drill on an isolated database. Confirm compatibility of any later migrations with both current and rollback image versions.

## Build versioned images (manual, after selecting a registry)

On the developer/CI machine, export an authorized registry prefix and a full commit SHA tag, then build and push **only when separately authorized**. Set the platform after discovering the target architecture; the commands below assume matching build/host architectures. For cross-architecture builds use reviewed `docker buildx build --platform ... --push` equivalents.

```sh
# Set IMAGE_PREFIX and IMAGE_TAG explicitly in the protected operator environment.
test -n "$IMAGE_PREFIX" && test -n "$IMAGE_TAG"
docker build --target api -f Dockerfile.services -t "$IMAGE_PREFIX/api:$IMAGE_TAG" .
docker build --target worker -f Dockerfile.services -t "$IMAGE_PREFIX/worker:$IMAGE_TAG" .
docker build --target migrate -f Dockerfile.services -t "$IMAGE_PREFIX/migrate:$IMAGE_TAG" .
docker build -f apps/web/Dockerfile -t "$IMAGE_PREFIX/web:$IMAGE_TAG" .
docker push "$IMAGE_PREFIX/api:$IMAGE_TAG"
docker push "$IMAGE_PREFIX/worker:$IMAGE_TAG"
docker push "$IMAGE_PREFIX/migrate:$IMAGE_TAG"
docker push "$IMAGE_PREFIX/web:$IMAGE_TAG"
```

Preserve previous image tags. Image digests should be recorded before remote use. Base images follow Node 22 LTS, PostgreSQL 17 and unprivileged nginx stable; the application dependencies are lockfile-pinned. Capture resolved base digests in release evidence and review refreshed bases on each release.

## Remote sequence (future manual action, not performed by issue #3)

Transfer only reviewed Compose manifests to the operator-selected remote directory. Then use `ssh staging` and operate in that directory; do not pipe an unreviewed deploy script into SSH. In that authorized session, run `id -un` to discover the effective user and verify Docker/Compose access before proceeding. Do not assume that the alias selects root or that root login is required. Export `COMPOSE_PROJECT_NAME` to the chosen unique project name and ensure the protected `.env` is in place. Never print expanded configuration with real secrets.

```sh
docker compose --env-file .env -f compose.yaml -f compose.staging.yaml config --quiet
docker compose --env-file .env -f compose.yaml -f compose.staging.yaml pull
```

For an existing DB, take a logical backup **before** migration, choosing a protected path outside the DB volume. On the remote host:

```sh
# Set BACKUP_FILE to an operator-selected path in the protected backup directory.
umask 077
test -n "$BACKUP_FILE" && test ! -e "$BACKUP_FILE"
docker compose --env-file .env -f compose.yaml -f compose.staging.yaml exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > "$BACKUP_FILE"
test -s "$BACKUP_FILE"
```

Check the backup using `pg_restore --list` and perform the isolated restore drill. For a first deployment there is no prior DB to back up: start DB, wait for health, and explicitly record that fact. Once backup/prerequisites are confirmed:

```sh
docker compose --env-file .env -f compose.yaml -f compose.staging.yaml up -d --wait db
docker compose --env-file .env -f compose.yaml -f compose.staging.yaml run --rm migrate
docker compose --env-file .env -f compose.yaml -f compose.staging.yaml up -d --wait --wait-timeout 180
docker compose --env-file .env -f compose.yaml -f compose.staging.yaml ps
```

Check web, `/api/v1/health`, `/api/v1/openapi.json` through the approved HTTPS entrypoint, and the migration ledger. Record commit/digests, timestamp, backup evidence and health result. The worker is idle and business routes are absent; no anonymous-series or login acceptance claim is possible yet.

## Rollback and restore

For this database foundation, restore the previously verified application image tag in protected `.env` and repeat `pull` / `up --wait` only when the DB remains compatible. Rolling back `0002_integrity.sql` removes security/integrity enforcement, and `0001_domain.sql` deletes all business tables; neither is an automatic staging rollback. Do not delete volumes, reset migrations or change applied migration files. A migration rollback needs a reviewed backup/compatibility plan; image rollback alone is insufficient.

For a restore drill, provision a separate empty database, never the running application's database. Set `RESTORE_DATABASE_URL` and use `pg_restore --exit-on-error --no-owner --no-acl --dbname "$RESTORE_DATABASE_URL" "$BACKUP_FILE"`. Verify ledger, counts and health before considering any replacement of existing state. A real restore/replacement needs an explicit downtime/rollback decision and separate authorization.
