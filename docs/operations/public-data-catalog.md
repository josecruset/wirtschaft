# Expanded official catalog and public-access release

Owner instruction, 16 October 2026: expand the pilot to at least 50 genuinely different measures, make statistics accessible without edge BasicAuth, and deliver public self-registration while retaining application-level privacy. This supersedes the protected-only pilot authorization. The instruction also conditions gate removal on the concrete account release checks; missing mail-provider and retention decisions must not be bypassed.

## Implemented catalog

`apps/worker/src/import/expanded-registry.json` is the explicit reviewed allowlist: 54 World Development Indicators, five Eurostat housing/fiscal measures and two ECB monetary/exchange-rate series. Together with the existing six pilot definitions this is a potential 67-definition catalog; country and seasonal variants are not counted as additional underlying economic concepts. Some source definitions overlap, notably unemployment and fertility; report the actual source-specific definition count separately from unique economic concepts.

Ten themes cover prices, labour, output, income, public finances, money, housing, demography, education/health and energy/environment. Initial WDI coverage includes DE/ES/US/FR/IT/NL/PL/GB/CA/JP where nonmissing observations were verified. Fiscal WDI measures cover central government, not general government; the separate Eurostat S13 series provide the latter. WDI part-time employment is correctly identified as part-time employment, not female labour-force participation. Rates/ratios, nominal/real values, index bases, modelled ILO estimates and gross tertiary enrolment retain their definitions. Country coverage differs by measure.

WDI metadata and original numeric payloads were retrieved from `api.worldbank.org`. The full official metadata document explicitly reports `License_Type=CC BY-4.0` for all 54 selected WDI series. Unit, license type and license URL are checked again on each import; changed source definitions fail closed against the reviewed metadata fingerprint. Original publisher organizations remain in the public definitions. Eurostat data is confined to reviewed European countries. ECB source dimensions, currency, multiplier, collection basis, confidentiality and status are verified; M3 is millions EUR, seasonally and working-day adjusted, euro area changing composition. The exchange rate is monthly average USD per EUR. No FRED data is copied.

Original raw documents and checksums remain append-only. JSON numeric tokens are read before binary floating-point conversion. PostgreSQL's existing `numeric(30,10)` scale requires half-even rounding for some source values; that mapping is documented in the methods and affected observation reasons, while original tokens remain in the unchanged raw source record. WDI exposes no observation-finality flag: its observations are conservatively labelled estimated with an explicit explanation, not falsely final. ECB request `prepared` time is never presented as publication time. Source publication timestamps remain null when unavailable.

## Operations and publication

Migration `0011_reviewed_catalog.sql` only extends the reviewed audit/source/geography constraints and the importer publication trigger; it does not rewrite observations, introduce public table grants or weaken account capabilities. The operation routine fingerprint is updated to the exact reviewed trigger body. The paired down migration refuses rollback once expanded import audit exists. Revert application images while retaining data instead.

Build the worker. `node apps/worker/dist/import/catalog-cli.js list` lists only reviewed entries. Supply the existing separate importer URL through a protected `DATABASE_URL_FILE`; never put credentials in arguments or logs.

Example bounded PRIVATE import:

```sh
node apps/worker/dist/import/catalog-cli.js import WB:NY.GDP.MKTP.KD 2016 2025
```

Importer cannot publish, even by direct SQL. After rights, dimensions, representative source values, coverage and the import result have been reviewed, a separate schema operator can explicitly publish or withdraw the individual family:

```sh
node apps/worker/dist/import/catalog-cli.js publish WB:NY.GDP.MKTP.KD official-catalog-2026-10-16
node apps/worker/dist/import/catalog-cli.js withdraw WB:NY.GDP.MKTP.KD official-catalog-2026-10-16
```

The CLI checks the connection role, source rights/definition, series identities, methods and nonmissing coverage before publication. It never runs from startup or public HTTP routes. Import roles retain no account/dashboard access. Raw metadata and measurements remain private audit records; public provenance uses the existing restricted projection.

`compose.catalog-updates.yaml` is an explicit optional worker override. It adds the protected importer secret and a Wirtschaft-only egress network without opening ports. When enabled, the worker refreshes only already published registry entries at the first minute after 05:00 UTC each day, using bounded chunks (annual from 2010; monthly from 2016), including historical revisions. It never publishes a new family. A source-definition/license/flag change stops that family's refresh and reports a sanitized code. Other families continue. Idle mode remains the default; no implicit import or network access is added to default startup. Existing original pilot adapters still use their separate manual operator workflow.

## UI and acceptance

`/` is the new anonymous statistics entry with six two-chart examples, country/date controls, complete paginated catalog and topic/source/frequency/country search. `/explorer` retains arbitrary comparisons, dual axes, scatterplots, formulas and private account resources. `/pilot` retains the original monthly EU/US comparisons. Both catalog users follow pagination; the old first-100-series limitation is removed. Single series such as euro-area M3 have a chart and original-value table.

Local validation covers source identity/precision, unknown flags, changed licenses, pagination, bounded ranges, atomic private import, idempotency, direct publication denial, explicit operator approval/withdrawal and rollback evidence retention. Existing browser workflows are routed to `/explorer`; the landing has separate coverage. Runtime import counts, deployed images and visible browser acceptance must be recorded after actual execution, not inferred from these files.

## Account release prerequisites

Live discovery found `AUTH_MAIL_MODE=disabled`, no Wirtschaft SMTP secret, and issues #20/#23 still open. The owner was asked for an authorized provider, sender and actual test recipient with credentials supplied only via a protected file. Do not treat HTTP 202 or a local test mailbox as real delivery. Durable outbox, real verification/reset delivery and the approved account-retention/quota behavior remain separate unfinished acceptance items until implemented and verified. Keep the current gate where required by the owner's explicit release condition; do not claim public registration is complete.

No PR #36/backup upgrade, rotation activation, backup deletion, shared proxy restart or unrelated-container change belongs to this release.
