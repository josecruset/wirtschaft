# Data source acquisition and import strategy

Status: issues #5 and #25 implement reviewed Eurostat HICP, unemployment, population and fertility subsets plus direct US BLS unemployment. See the [current source catalog and owner-gated execution](sources/official-import-runbook.md). See [source/license verification, history limitations and execution](eurostat-hicp-import.md). The broader source list remains a specification; each additional source requires independent verification.

## Priorities
1. Prove one source end-to-end with a harmonized consumer price index (HICP) for Germany and Spain, using official Eurostat datasets if current access and license allow it.
2. Extend the same methodology to available EU and euro-area aggregates; align observation periods.
3. Add US CPI as a **separate** CPI definition and label it explicitly; do not advertise as directly identical to HICP.
4. Add GDP, unemployment, population, fiscal expenditure/debt/deficit and rates through separately reviewed sources.
5. Grow to large economies and subnational territories only where definitions and licenses are checked.

## Candidate publishers (to verify independently)
Eurostat, ECB, national statistics offices (such as Destatis and INE), US BLS/BEA/FRED, OECD, World Bank and IMF. Treat FRED as an aggregator where applicable and retain the underlying primary source.

## Import pipeline
Discover dataset -> verify legal use/license -> fetch HTTP/API response -> store retrieval metadata + checksum -> validate schema -> map series IDs, region codes, units, seasonal adjustment and calendar -> stage observations -> compare existing vintages -> commit new immutable observation revisions -> reconcile expected counts, time spans, nulls and changes -> publish only when checks pass.

## Idempotency and recovery
- Use source + external dataset identifier + external series identifier + observation period + vintage/revision as a stable candidate uniqueness key.
- Re-fetch of unchanged source response is a no-op; checksum import payload; retries must not multiply observations.
- Separate latest available from as-of/published-at lookup; record revised older observations without deleting prior versions.
- Capture job start/finish/status, request metadata, record counts, failures, source timestamp, and validation findings.
- Keep imports separate from public request latency; throttle requests and follow source rate limits.
- On partial failure, either roll back staged batch or clearly mark it incomplete and not public. Never present partially ingested values as complete.

## Metadata minimum
Publisher, dataset and source code, observation date span, release/vintage date, retrieval date, license and attribution, unit, scaling, frequency, seasonal adjustment, population scope, geographic scope, index basis, metadata URL and transformation formula.

## Testing
- Fixture: initial import, unchanged rerun, revised historical observation and missing period.
- Cross-check series total, sample count, date range and values against source fixture.
- Reject invalid data types, impossible period ordering, unknown geography, duplicate revision IDs and incompatible metadata.
- Never silently convert percentages to fractions, index levels to rates or nominal to real quantities.

## Open decisions
The DE/ES HICP endpoint, attribution, limits and retained-snapshot revision strategy are documented in the implemented adapter guide. Additional endpoints, sources, schedules, archives and production retention still require review.

## Official source expansion (#25)

The [reviewed source catalog](sources/catalog.md) and [operator runbook](sources/official-import-runbook.md) document real Eurostat labour/demographic families and the distinct BLS US definition. Data enters the existing catalog/observation/provenance APIs only after separate operator approval; new import CLI calls cannot publish. Existing #17 analysis/formula/dashboard contracts and revision/access rules are unchanged. Jan-1 population is not approved as an average-population denominator. No staging/public release is performed by this implementation.
