# Daily homepage chart

The homepage automatically shows one published series before the explorer. The
chart displays original levels, a definition, the latest available measured
value and its period, attribution, warnings, and a link to the source. Exact
decimal strings, missing-value reasons, revisions and methodology can be opened
below the chart. The date of the daily selection is distinct from the measurement
date and database snapshot.

Selection uses the calendar day in `Europe/Madrid` for all visitors, independently
of browser time zone. With the same public catalog, reloads select the same series
throughout the day. An open page checks the date every 30 seconds and on focus or
visibility changes. No background job or import is needed.

Only the existing public `/api/v1/series` and observations routes are used.
The date selects a region from ten commonly covered countries. Within that
region the chart considers up to 32 series in the API's stable ordering. If
the regional page has no eligible series, one unfiltered page of up to 32 is
considered. Duplicate IDs and series without at least two available periods are
excluded. Candidates are sorted by ID and interleaved by indicator, then selected
by calendar day. This keeps the daily chart independent of the paginated
homepage catalog and avoids repeating its full download.

Sparse catalogs may repeat a candidate. Empty selections, fewer than two
non-null measurements, and request failures are explained without invented
values. Publication changes can change the selection on the next load.
There is no claim of editorial ranking, statistical significance or daily
source updates.

The view shows up to five calendar years ending at the latest available period,
or ten for annual series. There are at most 2,000 original observations; unexpected
pagination fails visibly rather than truncating silently. Original decimal text
and nulls remain intact; ECharts converts values to floating point only for
plotting. The daily panel never reads saved dashboards, private formulas or
operator-only datasets and does not store user state. Existing authorization,
rate limits and publication controls stay in the API. No database migration,
API contract change, new dependency, import or publication is involved.

Verification: web unit/component tests cover stable rotation, day changes and DST,
bounded candidate lookup, independent catalog loading and retry, original-value rendering, failures/withdrawal and
request isolation. The daily-chart Playwright journey checks automatic chart
rendering, exact values and sources, midnight rotation, and mobile layout using
synthetic wire fixtures. Existing API tests check denied/forged access. These
local fixtures are test data, not evidence of a production data import or release.

## Live frontend integration

The live frontend is based on the existing `feat/private-ifo-statistics` release
stack (PRs 37–41), which has a separate `PublicPortal` for `/`. PR 44 added its
panel to the earlier Explorer-only application on main; it was never present in
the deployed frontend. This correction adds the shared daily panel to
`PublicPortal` before the catalog statistics and existing examples. `/explorer`,
`/pilot`, `/personal`, account-link routing, authentication and source publication
remain the existing live implementation. The catalog link targets `#katalog`.

The correction is stacked on the verified live frontend commit
`f619a51b7cdfdd26930ceea98bc6b9b53de7a41f`; it does not merge the other open PRs
into main. Only the static web assets need deployment. Build a pinned derivative
of the currently active web image with the verified frontend artifact, retain the
previous image and use the existing Compose stack to replace only `web` with
`--no-deps`. Do not deploy the main-only image over the richer live portal.
Record image IDs, source commit and artifact checksums outside Git, verify that
API/worker/database container IDs remain unchanged, and check the actual root page
with live data after activation. No schema, private snapshot, account, importer,
backup job or shared proxy change is required.
