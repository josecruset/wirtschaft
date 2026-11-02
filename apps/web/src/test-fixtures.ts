// Synthetic wire fixtures for UI tests only; never imported by the application.
import type { Comparison, Series } from "./comparison";
import type { Observations } from "./daily-chart";
export const indicator = {
  id: "00000000-0000-4000-8000-000000000003",
  code: "HICP_TOTAL",
  name: "Synthetic HICP index",
  category: "prices",
  definition: "Synthetic harmonised index level; not an inflation rate",
  unit: "index",
};
export const source = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "Synthetic test source",
  license: "Synthetic fixtures",
  url: "https://example.invalid",
  licenseUrl: "https://example.invalid/license",
};
export const fixtureSeries: Series[] = ["Germany", "Spain"].map((name, i) => ({
  id: `00000000-0000-4000-8000-00000000010${i + 1}`,
  indicatorId: indicator.id,
  regionId: `00000000-0000-4000-8000-00000000001${i + 1}`,
  datasetId: "00000000-0000-4000-8000-000000000002",
  externalSeriesCode: "fixture-" + name,
  frequency: "monthly",
  unit: "index",
  baseYear: 2025,
  seasonalAdjustment: "unadjusted",
  methodology: "harmonised synthetic",
  timeZone: "UTC",
  weekStartsOn: 1,
  firstAvailable: "2024-01-01",
  lastAvailable: "2024-03-01",
  indicator,
  region: {
    id: `00000000-0000-4000-8000-00000000001${i + 1}`,
    name,
    code: i ? "ES" : "DE",
    kind: "country",
  },
  dataset: {
    id: "00000000-0000-4000-8000-000000000002",
    sourceId: source.id,
    externalCode: "SYNTHETIC",
    title: "Synthetic fixture",
    description: "Test only",
    sourceUrl: "https://example.invalid/source",
    methodologyUrl: "https://example.invalid/method",
    lastImportedAt: "2025-01-01T00:00:00Z",
    licenseUrl: source.licenseUrl,
    source,
    attribution: "Synthetic fixture, not official statistics",
  },
  warnings: ["HICP index level, not annual inflation percent."],
}));
export const fixtureComparison: Comparison = {
  mode: "level",
  from: "2024-01-01",
  to: "2024-03-01",
  unit: "index",
  basePeriod: null,
  snapshotAt: "2025-01-01T00:00:00.000001Z",
  alignment: "canonical-calendar-union",
  series: fixtureSeries.map((metadata) => ({ metadata, baseline: null })),
  warnings: ["HICP index level, not annual inflation percent."],
  periods: ["2024-01-01", "2024-02-01"].map((periodStart, index) => ({
    periodStart,
    periodEnd: index ? "2024-03-01" : "2024-02-01",
    values: fixtureSeries.map((_, i) => ({
      value: index && i ? null : "100.1234567890",
      observation: {
        id: String(1 + index * 2 + i),
        periodStart,
        periodEnd: index ? "2024-03-01" : "2024-02-01",
        value: index && i ? null : "100.1234567890",
        status: index && i ? "suppressed" : "final",
        statusReason: index && i ? "Synthetic confidential value" : null,
        revisionNo: 1,
        sourceVintage: "synthetic-v1",
        publishedAt: null,
        importedAt: "2025-01-01T00:00:00Z",
        sourceUpdatedAt: null,
        retrievedAt: "2025-01-01T00:00:00Z",
        sourceFlags: null,
        payloadSha256: "a".repeat(64),
        sourceUrl: source.url,
        attribution: "Synthetic fixture",
      },
    })),
  })),
};

export function fixtureObservations(series = fixtureSeries[0]!): Observations {
  return {
    series,
    snapshotAt: fixtureComparison.snapshotAt,
    nextCursor: null,
    warnings: fixtureComparison.warnings,
    observations: fixtureComparison.periods.map((p) => ({
      ...p.values[0]!.observation!,
    })),
  };
}
