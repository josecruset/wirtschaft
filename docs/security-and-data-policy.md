# Security and data governance policy

Status: proposed controls for Codex implementation; not a claim of completed security review.

## Access model
- PUBLIC: catalog metadata and explicitly publishable observation series, anonymous analyses bounded by quotas; login not required.
- USER: create/update/delete own dashboards, charts and formula definitions; retrieve own nonpublic data.
- PUBLIC DASHBOARD: read-only published configurations, only when explicitly made public; formula references must have a safe public-resolution strategy.
- SHARE LINK: optional unguessable bearer token with configurable expiration and revocation; token grants read of a single shared dashboard only, not account access.
- ADMIN: import jobs, dataset validation/approval, account moderation; isolate from public routes.
- Every nested resource access resolves ownership via its parent; never rely on the browser's supplied owner_user_id.

## Authentication
- Email uniqueness and username uniqueness enforced; email verification and password reset with time-limited single-use token digests.
- Argon2id password hash; no plaintext passwords or stored reversible secrets.
- Browser auth: high-entropy opaque cookie sessions with HttpOnly, Secure in production, SameSite=Lax (or stricter when feasible). Store only hashed session token server-side. Rotate on authentication and password/security events; expire, revoke and limit concurrent sessions.
- Mutating cookie-authenticated requests require CSRF defense and Origin checking; CORS origin allowlist in production.
- Rate limits for login, register, password reset and public computation. Do not expose whether email exists during password reset.
- Security headers and strict HTML sanitization for user-generated content; do not render arbitrary chart labels as executable markup.
- Audit security-sensitive changes without logging tokens or sensitive bodies.

## Data and licensing
- Record source ID, dataset ID, original series ID, retrieved timestamp, method, release/vintage timestamp, region, observation period and numeric type.
- Dataset redistribution, export and caching MUST follow the individual publisher's license; license review per source before automated ingestion.
- Preserve original published observations; do not silently rewrite observations following source corrections. New vintage produces separate historical version.
- Missing or suppressed values are distinct from zero; keep explicit status/flags.
- Region aggregates have their own officially published series; do not sum rates or average nonadditive indicators unless the formula is formally justified.
- Derived values carry formula version and resolved input vintages so charts can be reproduced later.
- Prevent misleading comparisons through metadata: unit, frequency, seasonal adjustment, nominal/real, index base, denominator and methodology.

## Privacy
- Store minimal profile data; separate credentials from public datasets.
- Dashboard visibility defaults to private. Shared dashboard response excludes owner email, session data, unpublished formulas and private identifiers.
- Provide account deletion/export procedures and GDPR-oriented retention policy before production launch.
- Delete/revoke share links when dashboard is deleted. Avoid leaking data through exports, caching and background jobs.
- Backups encrypted and access controlled; define retention, recovery, key rotation and incident response before production.

## Operational gate to production
Document a threat model, verify authorization with negative integration tests, implement backups and restore drill, review sources' licenses, and configure HTTPS, email domain, secrets and monitoring. No penetration test has yet been performed.

## Official source expansion (#25)

The [reviewed source catalog](sources/catalog.md) and [operator runbook](sources/official-import-runbook.md) document real Eurostat labour/demographic families and the distinct BLS US definition. Data enters the existing catalog/observation/provenance APIs only after separate operator approval; new import CLI calls cannot publish. Existing #17 analysis/formula/dashboard contracts and revision/access rules are unchanged. Jan-1 population is not approved as an average-population denominator. No staging/public release is performed by this implementation.
