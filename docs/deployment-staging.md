# Private staging preparation — issue #11, Phase A

Target: `https://wirtschaft.cruset.com`. The owner supplied A-record target
`207.180.215.74` and SSH alias **`staging`**. These are planning inputs, not
verified infrastructure facts. Phase A contacts neither host nor domain, issues
no certificate, changes no DNS, installs no proxy and deploys nothing.

## Authorization boundaries

- **A (this change):** reviewed configuration, local isolated tests, draft PR.
- **B (separate owner authorization):** read-only inventory using `ssh staging`
  with the alias's configured user. Never substitute `ssh root@staging`.
- **C (separate explicit approval after review/merge):** chosen release, registry
  push/pull, server changes, certificate issuance and deployment. A planner output
  or an `--execute` flag is never authorization.

After B is authorized, review `deployment/inventory-host.sh` before running it:

```sh
ssh staging 'bash -s -- --authorized-read-only' < deployment/inventory-host.sh
```

The script reads OS, architecture, identity, RAM/disk, Docker/Compose, names and
ports of containers, networks, volume names, listeners/firewall, DNS A **and
AAAA**, and TLS metadata. It does not inspect environment credentials, install
software or use sudo. Permission-denied/missing-command results are **unknown**,
not evidence of absence. Ask the operator separately about proxy configuration,
certificate renewal, registry access, backup destination/encryption/offsite
copies, restore SLA, other applications, firewall rules and maintenance window.
Do not enumerate arbitrary private files. Record findings outside Git. No host
inventory has been performed for this PR.

## Chosen private configuration

`compose.staging.yaml` is a **standalone manifest**, deliberately not an overlay
on `compose.yaml`. The development manifest includes builds and environment
credentials; merging it would risk inheriting those settings. Use only the
staging manifest with a protected copy of `.env.staging.example`.

All five images require reviewed immutable digests. Application images must be
built from one full commit with `--build-arg RELEASE_SHA=<full-sha>`; the four
runtime images carry `org.opencontainers.image.revision`. Record base digests,
platform and dependency lockfile in release evidence. Select architecture only
after inventory. The existing Dockerfiles retain the approved Node 22,
PostgreSQL 17 and unprivileged Nginx stack. No commercial dependency is added.

Only web binds a selected **127.0.0.1** port. DB, API and idle worker have no host
ports. The private backend has no Internet egress. Migrate is a one-shot job;
startup neither seeds nor imports/publishes data. Importer is an operator profile
using its own login, without bootstrap or API secrets. Network access for a real
source import needs a separately reviewed egress arrangement; default imports
are offline only. Do not add an unrestricted host port or automatic import job.

API has five existing capability logins (public read, authentication, manifests,
dashboards, formulas); worker has only SELECT 1 connectivity, no table grants.
The importer inherits only the existing ingestion group. Bootstrap credentials
are mounted only in the migration job (and PostgreSQL initialization secret).
No database schema migration is added: bootstrap applies the existing ten paired
migrations through **0010_official_families.sql** and provisions two independent
operation logins. Re-running checks role attributes/memberships and the migration
ledger; it does not silently rotate credentials. Unexpected privileges fail.

## Secrets and access

Keep release env, secret directory, backup directory, key and rendered proxy
files at absolute paths **outside the checkout**. Directories 0700, files 0600;
secret files must belong to the non-root APP_UID used by the application and
migration containers. APP_GID must be nonzero. Compose file secrets are bind
mounts: verify actual ownership/readability on the target platform; Compose
`uid`/`mode` remapping must not be assumed. Paths, UID/GID, ports, registry and
resource limits in the example are intentionally unresolved until inventory.
The validator rejects placeholders, duplicate/unknown fields, mutable image tags,
shared principals/passwords, unsafe permissions and files inside the repository.

Generate eight independent URL-safe passwords with an approved secret manager;
never paste credentials into a shell command, log, Git, CI or PR. Required files:

| File | Contents |
| --- | --- |
| `postgres_password` | Bootstrap password, 16–128 URL-safe characters |
| `bootstrap_url` | `postgresql://<DB_USER>:<password>@db:5432/<DB_NAME>` |
| `runtime_passwords` | JSON with exactly API/AUTH/MANIFEST/DASHBOARD/FORMULA/WORKER/IMPORTER `_DB_PASSWORD` keys |
| `api_url`, `auth_url`, `manifest_url`, `dashboard_url`, `formula_url`, `worker_url`, `importer_url` | Matching independent PostgreSQL URLs |
| BACKUP_KEY_FILE (separate path) | 32 cryptographically random bytes as 64 lowercase hex digits |

`deployment/runtime.cjs` reads mounted files inside the process; actual connection
URLs/passwords do not appear in Docker container environment metadata. Docker
administrators and host root still have secret access. Remove completed migration
containers only after recording their image identity and sanitized job/ledger evidence; rotate by a separately
reviewed coordinated DB/client procedure, not by changing a file alone.

Use the existing verified HTTPS proxy if available. `deployment/nginx.conf.template`
is an optional **Nginx http-context template**, not a replacement for an unknown
host proxy. For Traefik/Caddy/another proxy, translate the same invariants after
inventory and review; do not install a competing proxy. Render with
`node deployment/proxy.mjs <reviewed-input.json> <external-output.conf>`.
For an existing container-Traefik file provider, the optional
[dedicated-network variant](traefik-staging.md) removes all host ports and
disables Docker discovery; it preserves the host-Nginx default.
Inputs: explicit `httpListen`, `httpsListen`, `certificate`, `certificateKey`,
`authFile`, `upstreamPort`. Paths must be absolute and contain no directives.
Test with the actual selected proxy's configuration validator before reload.

The template redirects cleartext to the fixed HTTPS origin and requires separate
edge Basic credentials on **every HTTPS route**, including API, assets, health and
share links. Provision those credentials through the operator's protected
password-file tooling; they are independent of application passwords. No edge
authentication is performed over cleartext. Strip Basic Authorization and client
forwarding identity before proxying to loopback; disable edge request logs to
avoid credentials/usernames/query tokens in logs. TLS 1.2/1.3, short initial HSTS
(no subdomains), exact host, trusted public certificate with full chain and
monitored renewal are required for C. Local tests use a temporary test certificate
and do not establish public certificate validity or renewal. ACME/DNS/firewall
changes remain pending B/C; choose an existing compatible challenge/renewal path
without bypassing the private application gate.

The API fixes `AUTH_MODE=https`, exact public origin and `AUTH_MAIL_MODE=disabled`.
Secure host-only cookies, Origin and CSRF checks remain server enforced. Edge
credentials do not confer application ownership/admin privileges. Existing
verified synthetic/test accounts can sign in; new registration and link requests
fail uniformly with 503 before writes. **Do not expose public registration** until
issue #20 durable verified SMTP delivery and issue #23 legally reviewed retention,
account deletion and quota policies are complete. Do not implement those issues
as an incidental deployment change. Real imports stay private until the source
and publication approvals described in [the import runbook](sources/official-import-runbook.md).

## Verification and remaining decisions

`pnpm test:staging` operates only on a local Unix Docker context and a newly
created isolated test project. It builds on the ordinary Compose smoke images (on macOS/Colima set `STAGING_TEST_TMPDIR` to an
external protected directory shared with the local Docker VM),
overrides their local tags only in its temporary test manifest, and tests the
actual production manifest/secret entrypoint with synthetic records. It validates
Nginx syntax, local TLS trust, all-route denial, HTTPS cookies, disabled signup,
least privilege, migration rerun, encrypted backup/authentication and an isolated
restore retaining owners/ACL/RLS/ledger/counts. It never uses SSH, real DNS,
public TLS or real source imports. CI includes this check, full application,
PostgreSQL and browser tests; there is no deployment workflow.

Before C, resolve proxy type/listeners, DNS A/AAAA, public certificate/renewal,
platform, paths/ownership, registry/pinned images, resource budgets, named-volume
collision checks, backup/offsite access and retention, approved rollback release
and maintenance window. [The operator sequence](bootstrap-operations.md) provides
plans and explicit manual gates. A local green test is not staging acceptance.

References: [Compose secrets](https://docs.docker.com/compose/how-tos/use-secrets/),
[Nginx Basic authentication](https://nginx.org/en/docs/http/ngx_http_auth_basic_module.html),
[Nginx TLS](https://nginx.org/en/docs/http/ngx_http_ssl_module.html),
[PostgreSQL pg_dump](https://www.postgresql.org/docs/17/app-pgdump.html),
[pg_restore](https://www.postgresql.org/docs/17/app-pgrestore.html).

## Independent review corrections

[Review 5533670346 safeguards](review-28-safeguards.md) specify the expanded
operation-principal allowlist, PUBLIC baseline, shared backup snapshot, atomic
archive publication, concurrent-write tests and actual Linux secret-mount checks.
The backup guarantees synchronized transactional table state; it does not claim
atomic global role/sequence consistency. Administrator DDL/role changes still
require a controlled window and Phase C review. No exclusive global locks or
connection termination enforce that window in Phase A.
