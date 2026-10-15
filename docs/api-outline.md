# REST API outline

Base path: `/api/v1`. OpenAPI 3.1 contracts should be generated and tested as part of the implementation.

| Area | Illustrative routes | Access |
| --- | --- | --- |
| Authentication | `/auth/register`, `/auth/login`, `/auth/refresh`, `/auth/logout`, `/auth/verify-email`, `/auth/reset-password` | Public or authenticated |
| Account | `/users/me` | Authenticated |
| Catalog | `/indicators`, `/regions`, `/sources`, `/datasets` | Public read |
| Series | `/series`, `/series/{id}/observations` | Public read |
| Analysis | `/analysis/compare`, `/analysis/transform`, `/analysis/correlations` | Public with request limits |
| Formulas | `/formulas`, `/formulas/{id}/versions` | Owner write; selected public read |
| Dashboards | `/dashboards`, `/dashboards/{id}`, `/dashboards/{id}/charts` | Owner write; explicitly public read |
| Sharing | `/dashboards/{id}/shares`, `/shares/{token}` | Owner management; token-scoped read |
| Import/admin | `/admin/imports`, `/admin/catalog` | Administrator |

## Cross-cutting requirements
- Query filtering by region/indicator/dataset/frequency/date range and optional data revision vintage.
- Paginate catalog and observations; apply maximum series count and observation count per analysis request.
- Typed and standardized errors (problem details), stable IDs, explicit UTC timestamps and clear units.
- Cookie- or token-based sessions selected consistently; apply XSS/CSRF/CORS mitigations appropriate to chosen model, plus brute-force protection.
- Confirm user ownership on *both* top-level dashboards and nested charts, formulas, their versions and input series.
- Public/private flags and signed/token shares must never expose login tokens or data belonging to other users.
- Do not make HICP vs CPI or M2 vs M3 appear directly equivalent. Responses must include comparison warnings when appropriate.
- `GET /series/{id}/observations` must define how `latest`, `as_of` and exact revision semantics work.
- Background import jobs must be idempotent and observable.

The exact names and request/response schemas are delegated to Codex, subject to these constraints and tests.

## Implemented public subset (issue #6)

The catalog/observations routes, health and generated OpenAPI are now implemented. Their exact filters, decimal-text representation, pagination/revision semantics, source metadata, HTTP errors and restricted DB role are specified in [the public API guide](public-api.md). Anonymous bounded POST `/analysis/compare` and the configurable React explorer are implemented in issue #7: see [the comparison contract and rules](anonymous-comparison.md). Account/authentication is implemented in issue #8; saved dashboards, owner-scoped revisions and sharing in issue #9 (see [saved dashboards](saved-dashboards.md)). Admin/formulas and other analysis operations remain future specifications. The implementation uses lossless strings for `numeric(30,10)` rather than the original planned JSON number; synchronized public schemas and shared client types make this decision explicit.

## Implemented formula/export extension (issue #10)

The generated OpenAPI 3.1 document now includes owner-scoped GET/POST `/api/v1/formulas`, GET/PUT/DELETE `/api/v1/formulas/{id}`, POST `/api/v1/formulas/preview`, POST `/api/v1/formulas/{id}/result-sharing`, POST `/api/v1/dashboards/{id}/exports`, and anonymous POST `/api/v1/analysis/correlation` for exactly two series passing existing comparison rules. Dashboard tile requests/results are explicit comparison/formula unions; shared formula results have separate redacted schemas. Strict recursive AST, versions, profile, source provenance, errors and limits are generated from implementation. See [the formula/export guide](formulas-and-exports.md).

## Implemented cross-domain analysis (issue #17)

`POST /api/v1/analysis/explore` supports anonymous measurement analysis and authenticated exact owned formula-version inputs. Generated `AnalysisRequest`, `AnalysisResult` and redacted `SharedAnalysisResult` describe explicit view/alignment/normalization/lag, per-input provenance and bounded association. Dashboard request/result unions include analysis; existing comparison/correlation endpoints retain their original rules. See [the cross-domain guide](cross-domain-analysis.md).

## Official source expansion (#25)

The [reviewed source catalog](sources/catalog.md) and [operator runbook](sources/official-import-runbook.md) document real Eurostat labour/demographic families and the distinct BLS US definition. Data enters the existing catalog/observation/provenance APIs only after separate operator approval; new import CLI calls cannot publish. Existing #17 analysis/formula/dashboard contracts and revision/access rules are unchanged. Jan-1 population is not approved as an average-population denominator. No staging/public release is performed by this implementation.
