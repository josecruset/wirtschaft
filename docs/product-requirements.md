# Product requirements — Wirtschaft

**Status:** initial discovery specification, 2026-10-14. Requirements here are planned, not implemented.

## Vision
A self-service analytics portal for professionals working with economic, demographic and social statistics. Users select indicators and regions and freely combine data into dashboards; the portal is not limited to pre-curated comparisons or economic metrics only. Positive and negative relationships are equally in scope.

## Geographic coverage
- First-class comparisons: Germany, Spain, United States, European Union and euro area.
- Start with a broader selection of major economies as data availability permits (e.g. France, Italy, Japan, China); do **not** hardcode a fixed top-ten membership.
- Future expansion: German Länder, Spanish autonomous communities, US states and other countries.
- Region lists and group membership may change over time. EU and euro area are distinct statistical territories.

## Initial catalog
- Inflation: year-on-year, month-on-month where meaningful; price level and cumulative inflation since a user-selected base period.
- Unemployment rate and labor market measures.
- Money stock / monetary aggregate levels and growth, with definitions preserved (e.g. euro-area M3 vs US M2 are not synonymous).
- General government expenditure, gross debt, net lending/borrowing and fiscal deficits.
- Interest rates: policy rates, 10-year government bond yields, relevant lending rates.
- Real and nominal GDP growth, population changes, real wage developments.
- Expand into birth/fertility, pensions, migration by qualification, housing, public vs private employment/investment, education, health and crime.

## Core user experience
- Anonymous visitors can browse catalog, filter series, view charts, mix series and run exploratory comparisons without signing in.
- Filters: indicator, territory, date range, frequency, seasonal adjustment, units/normalization, data vintage.
- Chart types: line, bar, scatter and data table. Support multiple series; dual axes only when appropriately labeled.
- Transformations: growth rates, per capita, percent of GDP, common indexed base (e.g. 2000=100), inflation adjustment; distinguish measured from computed.
- Logged-in users can create multiple dashboards, edit and arrange chart tiles, and save reproducible configurations.
- Public or token-based share links, export to PNG/CSV and Excel as later increments. A read API for analysts.
- Users can define own formulas from allowlisted operations and official series, with permissions and versioning.
- Correlation exploration may analyze coincident or lagged changes; label sample sizes, coverage and missing-value decisions and state explicitly that correlation does not imply causation.

## Data quality and interpretation
Each time series must link to source/dataset, geographic region, indicator definition, units, frequency, methodology, observation period, publication status and revision history. Preserve original official values. Provide a clear comparability warning for harmonized/unharmonized indicators and avoid unqualified cross-country rankings. Treat proposed links between inflation and theft, or migration and labor market outcomes, as **hypotheses**, not pre-established results.

## Out of scope for first milestone
- Automated causal inference or forecasting.
- Universal source import coverage before proving a small set end-to-end.
- Automated alerts, notifications and correlation search at scale. These may come later.

## MVP definition of done
A user can discover public series in at least two regions, compare them without signing in, register and save a personal dashboard, return to it, export its displayed data, and see clear data provenance and methodological warnings. Anonymous access must not expose private dashboards or private formulas.
