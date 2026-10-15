# Existing container-Traefik integration

This is an optional variant of the standalone staging manifest, for an existing
Traefik 3.6 file provider. The host-Nginx option remains unchanged. It does not
install, configure, restart or upgrade an existing proxy. All target operations
still require the separate Phase C authorization described in
[the deployment guide](deployment-staging.md). Host inventory belongs outside Git.

## Confirm operator inputs first

Confirm the SSH target separately from the historical DNS planning address.
Obtain the existing HTTP/HTTPS entrypoint names, watched file-provider directory,
its host/container mount mapping, certificate resolver/challenge or an existing
trusted certificate, renewal responsibility, and the proxy process UID. Do not
read unrelated configuration or ACME/account/credential files. No entrypoint or
resolver name in the example below is a discovered host fact.

Choose the existing configuration management process with the operator. A new
file in an already watched directory can avoid replacing static configuration
and restarting a shared proxy, but the mount alone does not establish that
watching is enabled. A Docker network connection also needs to be retained in
that process for future proxy recreation. Never restart a shared proxy or change
global TLS/network settings without the corresponding reviewed maintenance plan.

Use a dedicated bridge named `<COMPOSE_PROJECT_NAME>-proxy` with only the existing
proxy and the Wirtschaft web service. Do not use an existing shared application
network. Backend is still internal; API/DB/worker/importer/migrate do not join the
proxy network. Docker administrators and host root remain trusted. Restrict
untrusted local access; a private router alone is not a host security boundary.

## Select the variant

Copy the nonsecret `.env.staging.example` to the protected external release file,
resolve the existing fields and add:

```dotenv
PROXY_MODE=traefik
STAGING_WEB_PORT=0
```

`0` is an explicit unused sentinel for this variant. The planner and backup tools
select **both** `compose.staging.yaml` and `compose.staging.traefik.yaml` together.
The overlay uses Compose `!reset []` to remove web ports entirely; it requires
Compose 2.24.4+ and is tested after Compose normalization. Do not apply the overlay
to the development manifest or omit it when manually invoking Compose. With no
PROXY_MODE field, the existing loopback/host-Nginx mode and port validation remain.

Manual Compose arguments for this variant are:

```sh
docker compose --project-name <reviewed-project> --env-file <protected-release.env> \
  -f compose.staging.yaml -f compose.staging.traefik.yaml <reviewed-action>
```

Each service has `traefik.enable=false`, even web. Only the reviewed file-provider
fragment routes to the fixed dedicated DNS alias `<project>-web:8080`; the Docker
provider cannot automatically create an unprotected second Wirtschaft route.
Actual provider exclusions, competing host rules and catch-all routing must still
be reviewed with the proxy operator. No host port or `host-gateway` is needed.

## Render a private route locally

Create a nonsecret input JSON outside Git using **verified** names and the path
of a new, separately provisioned private usersFile inside the proxy's existing
mount. Do not overwrite or reuse another application's credential file.

```json
{
  "project": "wirtschaft-staging",
  "httpEntryPoint": "replaceWithReviewedHttp",
  "httpsEntryPoint": "replaceWithReviewedHttps",
  "certificateResolver": "replaceWithReviewedResolver",
  "authFile": "/operator-selected/in-proxy/wirtschaft.htpasswd"
}
```

Set `certificateResolver` to JSON `null` only when the operator deliberately uses
an existing certificate in the proxy certificate store. This does not disable TLS
verification or authorize a default/self-signed certificate. The fragment never
reads or embeds any private key, hash, password, label secret or ACME file.

```sh
node deployment/traefik.mjs <reviewed-input.json> <unique-external-output.yaml>
```

Output is JSON-compatible YAML with mode 0600, no overwrite, outside the checkout.
Prepare it outside the watched directory; after validation, publish the completed
new fragment atomically through the operator's configuration process.
No server action is performed. Prepare the usersFile with separately managed edge
credentials (prefer bcrypt), 0600 and readable by the actual proxy UID; protect
its parent directory and keep hashes out of labels, arguments and logs.

The exact-host HTTP router redirects to HTTPS (Traefik permanent redirect: 301).
The HTTPS router authenticates every path before buffering a bounded 16 KiB body,
removes Basic Authorization, clears untrusted forwarding/identity headers, uses
the fixed Host and HTTPS protocol, and sets short HSTS/nosniff/no-referrer headers.
TLS options are scoped to this route, require TLS 1.2/1.3 and strict SNI. Router
access logs, tracing and metrics are disabled to avoid query/auth metadata. Never
enable debugging or credential/header logging as part of troubleshooting.
No middleware exclusion for API, health, assets or shares exists. A missing auth
store must fail closed. EntryPoint-level authentication, redirects, custom
middlewares or observability on the real shared proxy can alter behavior and need
actual acceptance checks; the renderer cannot establish those host settings.

Reference: Traefik [BasicAuth usersFile/removeHeader](https://doc.traefik.io/traefik/v3.6/reference/routing-configuration/http/middlewares/basicauth/)
and [file-provider configuration](https://doc.traefik.io/traefik/v3.6/reference/install-configuration/providers/others/file/).

## Review, release and acceptance

Review/merge the adaptation before deployment. Select a full reviewed commit,
immutable amd64/arm64 image digests matching the discovered platform, private
registry pull mechanism, external paths/UIDs, resource reserve, backup/key/offsite
procedure, retention/RPO/RTO and administrator-controlled DDL/role/password-free
window. No new SQL migration or new application capability is introduced here.
Follow [bootstrap/backup/rollback order](bootstrap-operations.md), including the
first backup and isolated restore immediately after a verified first bootstrap,
before opening access. Keep mail/registration and source publication gates.

The host-side planner/backup tools require Node 22 and a local Docker CLI/Compose.
Inventory must establish those tools; Docker availability alone is insufficient.
If Node is absent, choose and validate an approved transient operator-container
runtime with the local Docker CLI/socket and identical absolute host bind paths,
or separately review an installation. Do not substitute a remote Docker context,
run package installation on assumption, or put runtime DB credentials in Env.

After separate Phase C approval, provision only the new protected Wirtschaft
paths/network/credential and route files through the selected operator process.
Keep existing routes untouched and retain before/after evidence. Resolve DNS A
and AAAA deliberately; do not leave an old IPv6 record pointing elsewhere.
Provision trusted TLS/renewal with the existing reviewed ACME path, without
opening the application gate. An ACME challenge is not a reason to exempt app
paths from authentication. Confirm inherited CAA policy before issuance.

Acceptance must verify public certificate/hostname/chain/expiry, renewal,
HTTP redirect, 401 without edge credentials on every HTTPS route, wrong-password
denial, authenticated UI/API, body limit, header spoofing/CSRF/owner denials,
Secure cookies and no untrusted direct network/host-port access. Check existing
services using the operator's regression plan. Record exact images, commit,
ledger, target UID/secret mount checks, backup and isolated restore evidence.
No staging acceptance follows from local green tests.

For initial-deployment failure, keep the gate closed and preserve the new data
volume/evidence; remove/disable only the new Wirtschaft routing/services under the
approved plan. There is no previous application release to invent. Later rollback
requires reviewed compatibility with retained schema, previous pinned images,
and `--no-deps`; never previous migrations, `down -v`, prune or an automatic live
restore. Removing a frontend network requires accounting for the existing proxy
attachment, without disrupting its other networks.

## Executed local coverage

`pnpm test` validates both normalized manifests and rejects ambiguous proxy mode,
ports, unsafe names/paths and injected renderer inputs. `pnpm test:staging` runs
the existing complete app/backup/restore smoke, followed by an isolated Traefik
test with the actual generated route, Compose overlay and a synthetic echo
upstream. It tests TLS 1.2/1.3, every-route auth, wrong/absent credentials,
oversized requests, spoofed headers, wrong Host, redirect, no web host ports,
separate-bridge denial, log privacy and missing-usersFile fail-closed behavior.
The echo test verifies the new edge/network contract; it does not replace the
existing application/DB/browser tests. No real credentials/data/DNS/host are used.

The smoke test publishes configuration updates by same-filesystem atomic rename,
as required by the operator procedure above. In-place writes can let the file
provider read an empty intermediate file and remove its certificate store,
causing a client certificate failure instead of the intended auth-store test.
The missing-usersFile check requires the corresponding proxy diagnostic and an
HTTP 404 over verified TLS, then restores the valid configuration and checks
authenticated success plus unauthenticated denial. TLS errors are not accepted
as evidence that the missing-usersFile test passed.
