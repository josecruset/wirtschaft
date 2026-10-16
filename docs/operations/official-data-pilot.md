# Official-data pilot, 16 October 2026

The running portal previously contained zero datasets and observations. The owner explicitly requested verified official measurements and interactive charts inside the existing complete BasicAuth staging gate, including bounded source publication for this pilot. This approval covers HICP, monthly unemployment (SA and NSA), population, fertility and direct BLS US unemployment. It does not authorize open internet access to the data API, public registration or removing the edge gate.

Entry: https://wirtschaft.cruset.com/pilot. Use the existing private BasicAuth credentials. No new application account is needed to explore these views. `/` retains the free-form explorer and links to the pilot. Account-owned dashboards still require separate application authentication.

## Data loaded and reviewed

| Family | Official dataset | Imported window | Latest nonmissing measurement |
| --- | --- | --- | --- |
| HICP, DE/ES | Eurostat `prc_hicp_minr`, TOTAL, I25 | Jan 2024–Sep 2026 | Sep 2026 |
| Unemployment SA and NSA, DE/ES/EU27/EA21 | Eurostat `une_rt_m`; local NSA catalog code `une_rt_m_nsa` | Jan 2024–Sep 2026 | Aug 2026; September remains missing |
| Population, DE/ES/EU27/EA20 | Eurostat `demo_pjan` | 2020–2025 | 2025 |
| Fertility, DE/ES/EU27/EA20 | Eurostat `demo_find` | 2020–2024 | 2024 |
| US unemployment SA | BLS `LNS14000000`, CPS U-3 | Jan 2024–Sep 2026 | Sep 2026; October 2025 remains missing |

19 series, 407 observation entries, including 9 explicit missing entries (8 Eurostat unemployment September 2026 and 1 US October 2025). Data retrieved on 16 October 2026; original raw JSON, exact request URL, checksum, source flags and observation lineage retained in the existing database. Retrieval time is not substituted for a source publication timestamp. This is a manually loaded snapshot, not an automatically refreshing feed.

All families were first imported privately using the restricted importer. The existing separate schema-operator `reviewOfficialFamily` action approved the five newer families after exact metadata/coverage checks; HICP used its existing explicit `--publish` path. The repeat HICP retrieval inserted zero new observations and recognized all 66 measurements unchanged. New families' importer publication denial and API visibility guards remain intact. Family approval necessarily includes the official aggregate regions required by the existing adapters/helper; pilot charts focus on DE/ES/US.

Rights rechecked: [Eurostat reuse and attribution](https://ec.europa.eu/eurostat/help/copyright-notice), [BLS public-domain statistics](https://www.bls.gov/opub/copyright-information.htm). US observations come directly from BLS, not Eurostat non-European data. Source/date, definitions, exact original values and statistical caveats accompany the results.

## Interpretation and importer compatibility

HICP is an unadjusted index, 2025=100, not an inflation rate. The cross-domain scatter uses NSA unemployment from the same country/month; exact monthly alignment, no averaging, filling or interpolation. DE/ES each have 32 complete pairs in the default window. This is exploratory association with possible trend/seasonality effects and no causal inference.

EU monthly unemployment uses ages 15–74 and source national estimation caveats; US CPS uses civilian noninstitutional population 16+. The time-series view places US on an independent labeled axis and warns about definitions and scale. It never sends these different definitions to the conservative same-indicator comparison endpoint. Population is the January 1 stock, not an annual-average denominator. Fertility is a synthetic period measure, not completed cohort fertility. Retained Eurostat Germany 2024 fertility is 1.36; the previously documented Destatis 1.35 discrepancy remains explicitly unresolved.

The current BLS API exposed two previously unsupported official footnotes. Unknown notes originally stopped the whole private import without partial observations. The adapter now accepts only these exact reviewed code/text/period combinations:

- `9`: October 2025, value `-`, exactly “Data unavailable due to the 2025 lapse in appropriations.” Preserved as missing with the reason and flag. [BLS methodological explanation](https://www.bls.gov/cps/methods/2025-federal-government-shutdown-impact-cps.htm).
- `12`: January 2026, numeric value, exact population-control revision explanation linking to [CPS population controls](https://www.bls.gov/cps/documentation.htm#pop). The measurement remains unchanged and the note does not falsely mark it provisional.

Changed/unknown text, wrong dates, contradictory values, duplicate flags and preliminary-plus-missing combinations fail closed. Regression tests cover these negative cases. No database schema migration or new grants were needed. The patched adapter was used only by the one-shot operator import; the permanent idle worker was not replaced.

## Deployment and verification

The frontend reuses the existing comparison and cross-domain chart components and public analysis APIs. `/pilot` supplies five preconfigured views, editable date windows, DE/ES scatter selection, tables and source definitions. It makes no import/publication calls and creates no dashboard or account records.

Only the Wirtschaft web service was recreated. Its existing nginx runtime, proxy configuration, network membership and all-route BasicAuth remain. API, database, idle worker, shared proxy, Duplicati and every neighboring container retained their identities; temporary operator containers exited. No backup upgrade code, service units, hooks, archives, receipts, restore evidence or rotation settings were changed. The temporary rotation lock was not lifted. PR #36 was not changed or merged.

Executed checks: frontend type/build; 28 frontend tests; worker tests including source/transport/negative cases; changed-file lint/format; live HTTP results for HICP, fertility, population, EU/US unemployment, and DE/ES scatter. Unauthenticated and wrong-credential requests remain 401 across root/pilot/API/assets; valid edge authentication still does not authorize account-owned dashboards. Registration remains disabled by the unchanged staging mail/auth configuration.

Visible browser acceptance completed on 16 October 2026 in the owner-authenticated Chrome session at `/pilot`. All five chart views rendered actual official measurements. Changing HICP start year from 2024 to 2025 reduced coverage from 33 to 21 months; reset restored 33. Fertility/population displayed the retained annual values and missing-year behavior. The unemployment chart displayed three curves on labeled independent axes and the source gap. The scatter country selector switched DE to ES and back: both rendered 32 complete pairs, with the matching country metadata. Pearson values were 0.7957602307 (DE) and -0.8214603801 (ES), shown as exploratory only. Screenshots of the rendered charts were captured and inspected in the chat. No further source or runtime change was required for this acceptance.

Additional optional Explorer check: the live catalog lists the 19 official series, but submitting a manually configured comparison caused Chrome to request BasicAuth again. That request was cancelled during this check, so the manually configured Explorer comparison is not recorded as passed. The direct `/pilot` route was reopened successfully using the existing credentials. This is separate from the completed five-view pilot acceptance; do not weaken the edge gate as a workaround.

Reverting the web image can restore the previous explorer without reverting database migrations, deleting data or altering backups. Dataset withdrawal must use the existing explicit operator helper; it preserves observations and lineage. Removing the BasicAuth route or launching a public service requires new owner approval and review of these pilot-only publication decisions.
