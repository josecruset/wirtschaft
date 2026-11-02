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

Only the existing public `/api/v1/series` and observations routes are used. Up to
five catalog pages of 200 series are considered, in the API's stable ordering.
Duplicate IDs and series without at least two available periods are excluded.
Candidates are sorted by ID and interleaved by indicator, then rotated by calendar
day. This gives different indicators a turn before their regional variants.
The sequence repeats after all candidates have had a turn. With one candidate it
necessarily repeats daily; empty catalogs, fewer than two non-null measurements,
and request failures are explained without invented values. Publication changes
can change the selection on the next load. There is no claim of editorial ranking,
statistical significance or daily source updates.

The view shows up to five calendar years ending at the latest available period,
or ten for annual series. There are at most 2,000 original observations; unexpected
pagination fails visibly rather than truncating silently. Original decimal text
and nulls remain intact; ECharts converts values to floating point only for
plotting. The daily panel never reads saved dashboards, private formulas or
operator-only datasets and does not store user state. Existing authorization,
rate limits and publication controls stay in the API. No database migration,
API contract change, new dependency, import or publication is involved.

Verification: web unit/component tests cover stable rotation, day changes and DST,
catalog bounds/pagination, original-value rendering, failures/withdrawal and
request isolation. The daily-chart Playwright journey checks automatic chart
rendering, exact values and sources, midnight rotation, and mobile layout using
synthetic wire fixtures. Existing API tests check denied/forged access. These
local fixtures are test data, not evidence of a production data import or release.
