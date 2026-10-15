# Bounded official data imports — issue #25

Built from main `e5e0f62cb64ad69a128cedfe168d4d1cd712d4c5`. See the [source decision table](catalog.md), [machine-readable retrieval evidence](retrieval-inventory.json) and [existing atomic ingestion design](../eurostat-hicp-import.md). All selected statistical measurements are public source data, without personal records or credentials. No real deployment, staging/server access, SMTP or storage-policy change is included.

## What is implemented

The existing importer now accepts fixed reviewed family adapters: `unemployment`, `unemployment-unadjusted`, `population`, `fertility`, `us-unemployment`. Eurostat JSON-stat validation, throttled bounded transport, atomic catalog/observation commits, immutable raw payloads and A→B→A revision chains share the HICP pipeline. There is no second copied ingestion engine, automatic job runner or live HTTP data fetch in the API.

Every family imports DE/ES/EU27_2020 and its **published** euro-area aggregate (EA21 unemployment, EA20 population/fertility); BLS imports US only. SA and NSA unemployment are separate catalog datasets: `une_rt_m` and local `une_rt_m_nsa`, both retaining official `UNE_RT_M` DOI, exact source URL/dimensions and independent series IDs. The local NSA suffix is not an official Eurostat code. Annual source frequency A maps to application Y; periods retain Jan 1/next Jan 1 UTC boundaries. Jan-1 population is a point stock represented by its reference-year interval, never interpreted as annual average.

Ranges are inclusive. Eurostat monthly: max120 months, twelve-month chunks. Annual: max10 years, one request per geography. Earliest accepted year1996. BLS: max36 months within at most3 calendar years, one calendar-year request each (whole source year validated, selected months retained), no registration key. At most40 successful monthly Eurostat requests or3 BLS requests/job. The [BLS API FAQ](https://www.bls.gov/developers/api_faqs.htm) currently permits25 unregistered queries/day and50 requests/10s. This manual CLI uses no expanded registered features; budget other clients on the same egress address and stop on application-level quota messages (no retries of HTTP200 failures). The project has no automatic scheduler or shared daily-IP quota tracker. Shared 30s deadlines,2MiB decoded responses, three attempts total for network/429/5xx, ≥1s throttle between every attempt, bounded exponential/Retry-After delay≤60s, strict JSON complexity/duplicate-key checks and redirects refused. No pagination is needed because fixed single-series/time-window requests bound every response; unexpected extra dimensions or truncated bodies fail closed.

`source_updated_at` stores Eurostat's dataset marker; every chunk/geography must agree, older snapshots fail. BLS provides no such marker: it stays NULL, including on jobs, and cannot prove source freshness beyond the retrieval timestamp. The serial import lock prevents concurrent interleaving but cannot detect an upstream stale cache with no version marker. Source publication timestamps remain NULL for both providers; import/retrieval time is never substituted. Only revisions actually observed after first ingestion are retained, not a reconstructed official release archive.

Zero is a measurement. Sparse/null/omitted observations become explicit missing revisions; confidentiality becomes suppressed only without a value; source flags remain in lineage. Disappearance does not prove an official retraction. Unknown flags, dimensions, ages, source identity, out-of-range values or duplicate periods reject the whole job. BLS's supported preliminary footnote is retained; unknown footnotes fail pending review. Failed jobs preserve already-retrieved raw audit records and never partially change the catalog/observations. HTTP404/retired sources fail; an operator must investigate rather than replace with a different definition.

## Operator execution and owner gate

Apply migration0010 after0009 using the normal migrator; provision the existing separate `wirtschaft_ingest` login capability using `db/provision-import-role.sql`. No new credentials, table, login or network exposure is introduced. The Compose worker stays idle on an internal network. Use a separately authorized local/operator CLI with outbound HTTPS and a protected importer `DATABASE_URL`:

```sh
pnpm import:official --family unemployment --from 2024-01 --to 2024-12 \
  --source-review eurostat-une_rt_m-2026-10-15 --history retained-snapshots
pnpm import:official --family unemployment-unadjusted --from 2024-01 --to 2024-12 \
  --source-review eurostat-une_rt_m-2026-10-15 --history retained-snapshots
pnpm import:official --family population --from 2021 --to 2024 \
  --source-review eurostat-demo_pjan-2026-10-15 --history retained-snapshots
pnpm import:official --family fertility --from 2021 --to 2024 \
  --source-review eurostat-demo_find-2026-10-15 --history retained-snapshots
pnpm import:official --family us-unemployment --from 2024-01 --to 2024-12 \
  --source-review bls-cps-2026-10-15 --history retained-snapshots
```

New families reject `--publish` before any job/fetch. The database also denies importer-role publication via direct SQL. Existing HICP explicit publication remains backward compatible. Reimports preserve a dataset's existing publication status, without approving a previously private dataset. The API's existing publication RLS prevents anonymous access before approval.

After inspecting license, definitions, completeness, real source spot checks and test outcomes, obtain the owner's approval for **each relevant family**. Only then use a **separate schema-operator connection**, outside the importer principal, to run this explicit action:

```sh
node db/review-official-family.mjs fertility eurostat-demo_find-2026-10-15 publish
# On licensing/source withdrawal, with the separate operator connection:
node db/review-official-family.mjs fertility eurostat-demo_find-2026-10-15 withdraw
```

The helper verifies current license/catalog/region/methodology/unit/calendar and complete series coverage, locks source/dataset/series rows and approves publication plus reviewed rate semantics atomically. There is no HTTP approval endpoint and no new runtime grant. Run separately for SA/NSA unemployment. Exact metadata citations are in the allowlisted adapters, not inferred from names. Rate classifications are ordinary/nonadditive, scale1, price basis none, with average/reference-period basis: this is not permission to average rates during frequency alignment. No per-capita/GDP/deflator denominator is approved. **Jan-1 population is intentionally unclassified** because formula-v1 supports average/end but lacks start-of-period stock semantics; inventing `average` would permit an invalid denominator. Its raw scatter/dual-axis/z-score comparisons still work.

Publication helper withdrawal works after license metadata changes. For provider-wide license withdrawal, atomically mark **all** affected datasets private (not just one family), then record updated licensing metadata; do not delete observations or lineage. Existing manifest/dashboard replay rechecks dataset visibility and withholds withdrawn evidence. Import rechecks exact reviewed license name/URL and refuses drift, but does not crawl legal notices on every scheduled run: the operator must review changes and revoke publication. A static review token is evidence of this code review, not legal-change monitoring.

Migration0010 expands only the fixed reviewed source/job/region envelope and adds the importer publication trigger. Existing audit, RLS and observation immutability remain. Down refuses any retained new-family job, including failed jobs, then restores the old constraints/trigger state; it never deletes evidence. Keep migrations/data when rolling application code back. No Prisma table/model change or API/OpenAPI shape change is required.

## Reproducible evidence and real comparisons

`retrieval-inventory.json` records exact request URLs, retrieval timestamps, source updates, dimensions, values/flags and SHA256 of the untouched source bodies in `fixtures/`. These fixtures are **real official source snapshots**, not synthetic tests and not evidence of public deployment. Independent spot checks: Spanish fertility2024 agrees numerically with INE1.10; US January2024 agrees with BLS's archived release3.7. German fertility2024 is **1.36 in the retained Eurostat snapshot versus1.35 in the July2025 Destatis release**; the exact cause is unverified. Keep the discrepancy and both dates, never silently overwrite or claim exact source agreement. A current-source snapshot may legitimately differ from an older press release.

The executable local acceptance script `scripts/verify-official-imports.mjs` uses a disposable `_test` database and distinct schema; it fetches the sources with the real transport, imports privately, repeats for idempotency, checks retained values/checksums and approves only that isolated schema for HTTP queries. It proves:

- monthly **unadjusted HICP vs unadjusted unemployment** for DE and ES via `/api/v1/analysis/explore`, exact monthly scatter/dual axes (prices versus labour market); no NSA/SA mixing;
- annual Jan-1 population versus fertility, same-country exact years, without treating the stock as a population denominator;
- SA EU unemployment versus SA US CPS in exploratory scatter, with different age/definition labels. Strict same-axis overlay is refused; no exact cross-country equivalence is claimed.

No interpolation or mean/sum of rates/indices is added; monthly/annual mismatches fail existing #17 guards. Correlation is exploratory, reports N/missing pairs and conveys **no causal or significance inference**. Small source samples do not establish a substantive economic finding. Dashboards/formulas retain #17's immutable observation/revision manifests and access checks; no formula rules are loosened for these data.

CI uses immutable fixtures only, not live internet/API quotas. Run all workspace checks, restricted PostgreSQL/HTTP tests and Compose/browser suite, plus the separate bounded live spot check. Existing synthetic browser journeys retain clearly synthetic labels; any new official screenshots must be labelled as retained official measurements and source vintage, without a significance claim.

Live acceptance on 2026-10-15: 19 successful requests per pass,164 inserted measurements initially (140 from new measures plus24 HICP), then164 unchanged and zero additional observations. Four cross-domain HTTP analyses succeeded (DE/ES each:12 monthly pairs and4 annual pairs). [Machine-readable evidence](live-acceptance.json) preserves requests, source timestamps/checksums, values and warnings. This is local acceptance only; the temporary schema was removed.
