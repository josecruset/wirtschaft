# Cross-domain analysis — issue #17

Built from main `2ce7129cf51424d1a5f701d634296ba58146c2b5`. This adds an explicit analytical workflow; `/analysis/compare` and `/analysis/correlation` retain their original conservative same-definition rules. There is no staging deployment, automatic merge, SMTP work, retention change, new live-source ingestion or issue #25 implementation.

## Explorer

Discover arbitrary public indicators/regions with the existing filters and add 2–8 series. Select **Arbeitsweise → Fachübergreifende Analyse**. The analysis list supports removal/reordering, separate per-series aggregation and axis assignment. Choose dates (inclusive start/exclusive end, complete target periods), view, target frequency and alignment, normalization and optional X/Y association. Data, loading, unavailable/unsupported cases and exact tables are visible; changing parameters clears the previous result and dashboard candidate. Automatic axis scales or zero-including scales are explicitly selectable and resettable; zero inclusion retains negative values.

- **Overlay:** every series sharing an axis must have a demonstrably compatible semantic identity (definition, method, unit, base and reviewed unit metadata), or the same explicit normalization. A common textual unit such as “percent” is insufficient to establish matching denominators. Use dual axes, scatter or normalization otherwise.
- **Dual axes:** select left/right for each input; both must be used. Each axis independently passes the same compatibility check. Axes show units; source definitions and original scales remain visible. Independent ranges can visually exaggerate relationships; the warning remains visible.
- **Scatter:** select an X/Y pair independently of the other chosen inputs. Points and the pair table expose both reference periods, X/Y units and exact decimal strings. Other selected series remain in the main table/provenance. Positive or negative relationships are exploratory associations, never causal findings.
- **Index:** choose one common, existing positive target-period baseline. Reviewed ratio quantities/currencies/index levels may be indexed; unreviewed measurements and rates are refused. Existing formula results must be indices for this transformation. Values are `100*x(t)/x(base)`, with each original baseline retained.
- **Z-score:** each input uses its own available values within the selected output window; at least three nonconstant values are needed. `(x-mean)/populationSD`, with variance divided by N. The exact calculation uses precision 60; displayed mean/SD and transformed values use ten decimal places, half-even. This is descriptive window standardization, not a hypothesis test or a claim of matching definitions.

Existing **Meine Formeln** supplies per-capita, percentage-of-GDP, deflation and growth. Choose an exact owned version in the analysis builder (refresh the formula list after creating one). Formula-v1's AST, dependency, unit, scale, region, price-base, denominator and calendar checks remain unchanged. Population denominators must be period averages of the same territory; GDP must be reviewed compatible currency flows. There is no inferred FX conversion, cross-region denominator substitution or arbitrary expression execution. Formulas execute at their native common frequency before the analysis transformation; aggregating a derived formula is deliberately refused. Create a properly defined source/formula instead of summing rates.

## Time and statistical policy

`exact` requires matching native/target frequency, timezone, weekly anchor and actual canonical interval boundaries. Unlike definitions/regions may be explored, with explicit warnings; no regional aggregate is computed. Different seasonal adjustments are disclosed. Target windows must contain whole target periods. Original missing/suppressed/retracted values and reasons remain in source evidence.

`aggregate` supports monthly → quarterly/annual and quarterly → annual. Every affected input needs its own operator:

| Operator | Required operator review | Calculation and missingness |
| --- | --- | --- |
| `none` | Same native/target calendar | Exact periods, including explicit gaps |
| `sum` | Quantity/currency, `periodBasis=total` (flow) | Sum all expected source periods; any absent/null component makes the target null |
| `end` | Quantity/currency, `periodBasis=end` (stock) | Select the actual final canonical source-period value; no earlier nonmissing substitution |

No daily/weekly aggregation, upsampling, interpolating, zero-filling, automatic annualization or naive sum/average of percentages/indices is supported. Ranges must fully cover target intervals. Rates, index weights and average-population downsampling lack a documented denominator/weight integration in this release and return `weights_required`; a complete rate aggregation is future work, not approximated by arithmetic means. Source classifications come only from operator-reviewed `series_semantics` and are invalidated by definition/calendar/unit drift. Units/scales remain original during aggregation; named formula-v1 transformations explicitly normalize units/scales when appropriate.

Lag is an integer **−12…12 target periods**, always `x(t), y(t+lag)`: positive means Y is later, negative means Y is earlier. Only pairs wholly inside the requested window count as candidates; lag-edge exclusions are not missing pairs. Pairwise complete values supply N and Pearson. Missing pairs, constant series and N<3 are explicitly reported; the chart/table can remain available when Pearson is undefined. There is no significance test, detrending, multiple-testing correction, causal analysis or promise of independent samples. Normalized or trending levels can produce misleading correlations.

The stock/flow distinction follows the [IMF manual](https://www.imf.org/-/media/files/data/guides/mfsmcg_merged-web-pdf.pdf); the warning on interpreting scatter associations follows [NIST's scatter-plot guidance](https://www.itl.nist.gov/div898/handbook/eda/section3/scatterp.htm). These references inform conservative implementation choices; they do not certify any synthetic or future source classification.

## API, authorization and bounds

`POST /api/v1/analysis/explore` uses strict JSON, no query fields and generated OpenAPI 3.1/TypeScript schemas. Example (substitute actual published UUIDs):

```json
{
  "kind": "analysis",
  "inputs": [
    {"seriesId": "00000000-0000-4000-8000-000000000001", "axis": "left", "aggregation": "none"},
    {"seriesId": "00000000-0000-4000-8000-000000000002", "axis": "left", "aggregation": "none"}
  ],
  "from": "2021-01-01", "to": "2025-01-01",
  "mode": "scatter",
  "alignment": {"policy": "exact", "frequency": "monthly"},
  "normalization": {"method": "none"},
  "lag": 1, "x": 0, "y": 1, "correlate": true
}
```

Measurement inputs optionally use mutually exclusive `revisionNo`/`sourceVintage`; a request-level `asOf` excludes both. The timestamp is an ingestion filter, not an official publication/commit snapshot guarantee. A formula input replaces `seriesId` with `formulaVersionId`; it requires the established verified owner session, Host/Origin and session CSRF, and cannot use asOf. A measurement revision selector conflicting with the same underlying formula dependency is rejected rather than overwritten. Missing/private/foreign identifiers use generic 404; spoofed owner/admin/IP headers grant no rights.

Public requests retain 1200/minute/eight concurrent process limits. An additional analysis capture budget (30/minute/two active) is shared by explorer and internal dashboard captures; formula resolution also consumes the existing formula execution budget. Max 8 unique selected inputs, 8 underlying measurement sources, 8 transitive formula versions, 3660 days including formula baseline/lag inputs, 2000 periods/source/output, 2000 observations/source and 8000 total, 128000 analysis work. Formula-v1 additionally enforces its own AST/work limits. Bodies ≤16 KiB; immutable canonical evidence ≤8 MiB. Oversize/incompatible computations fail without truncation. No new paid service, dependency, administrative HTTP surface, auth role, credential or scheduling is added.

## Reproducible dashboards, sharing and exports

**Analyse zum Dashboard hinzufügen** captures the actual inputs again on save under one consistent MVCC statistics snapshot. The immutable evidence is the save-time result, not a promise to persist an earlier anonymous preview timestamp. Measurement inputs and all formula dependencies are resolved together, using the same restricted public statistics pool. Formula definitions are resolved/rechecked with their existing separate owner capability. Sources, original decimal strings, all input grids including gaps and baseline/lag history, operator semantics, dependency versions, execution profile, alignment, axes, normalization, lag and result checksum are frozen in manifest **format 3 / cross-analysis-v1**. Replay reconstructs and validates the complete canonical result; unsupported/tampered evidence becomes unavailable, with no latest fallback. Formats 1/comparison-v1 and 2/formula-v1 remain supported unchanged.

Title/layout/view edits and reopening old revisions retain the exact evidence after positive corrections. **Vergleich Diagramm … bearbeiten** restores analytical controls; calculating and explicitly replacing the tile captures new evidence on save. Permissions are checked again after computation. Every source remains subject to current publication/license and retraction controls, including retractions of previously absent periods. Reviewed semantic changes withhold old evidence. Source/publication locks, formula row locks and final session/grant rechecks use the established transaction policy.

Anonymous shares contain permitted outputs/public source provenance but no formula IDs/names/AST/bindings, owner/session/share/evidence identifiers or private configuration. Every transitive formula still needs explicit `resultSharing` approval; revocation, formula deletion, disabled owner, withdrawn license/publication or retracted observation withholds the entire tile. Public/token grants pin one reviewed dashboard revision and remain independently revocable. CSV/XLSX exports remain freshly authorized owner-only exports of the exact selected chart revision/page; they preserve per-series units and original complete source evidence. Existing escaping, spreadsheet text-cell and byte/cell limits remain in force.

## Migration and local verification

Additive **0009_cross_analysis.sql** introduces no business table and rewrites no existing values. It adds a security-barrier projection of current public operator classifications and a private owner-bound validation helper, extends the existing manifest save/dashboard capabilities for format 3 and preserves old branches. Public LOGINs gain SELECT on the projection only, not the raw semantic table or helper functions. Re-run normal bootstrap/public role provisioning after migration; runtime checks allow only the new reviewed projection/helper capability. The worker receives no new rights. SQL down/up is tested; down refuses any format-3 evidence and otherwise restores the preceding functions/format constraint. Do not remove evidence to force rollback. Existing 20-manifest/owner and other retained quotas are unchanged.

Run the full verification set:

```sh
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm db:validate
pnpm openapi:check
# Dedicated disposable PostgreSQL _test database:
pnpm test:db
# Isolated local containers + real proxy/API/Postgres + desktop/mobile browser:
pnpm test:compose
```

Synthetic opt-in seed: `SEED_FIXTURES=1 node db/fixtures/cross-analysis.mjs` with `TEST_DATABASE_URL` ending in `_test`. This supplies monthly/quarterly/annual births, theft, average population, pension beneficiaries, spending/GDP, unemployment rates and price indices, with reviewed synthetic semantics and a suppressed observation. It never runs on application startup, makes no source requests and cannot be used against a non-test database. The Compose smoke seeds it explicitly in its isolated database and runs all existing journeys plus the cross-domain journey. No licensed live cross-domain findings are claimed; real-source catalog expansion requires its own source/license/operator review follow-up.

Synthetic chart-only browser evidence (no account or share secrets): [desktop scatter](screenshots/cross-analysis-scatter-desktop.png), [mobile scatter](screenshots/cross-analysis-scatter-mobile.png), [desktop dual axes](screenshots/cross-analysis-dual-axis-desktop.png), [mobile dual axes](screenshots/cross-analysis-dual-axis-mobile.png). Exact executed commands, counts and exact-head GitHub CI are recorded in the Draft PR.

## Official source expansion (#25)

The [reviewed source catalog](sources/catalog.md) and [operator runbook](sources/official-import-runbook.md) document real Eurostat labour/demographic families and the distinct BLS US definition. Data enters the existing catalog/observation/provenance APIs only after separate operator approval; new import CLI calls cannot publish. Existing #17 analysis/formula/dashboard contracts and revision/access rules are unchanged. Jan-1 population is not approved as an average-population denominator. No staging/public release is performed by this implementation.
