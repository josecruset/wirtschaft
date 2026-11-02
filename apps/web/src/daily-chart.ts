import type { components } from "@wirtschaft/contracts";
import { requestJson, type Comparison, type Series } from "./comparison";

export type Observations = components["schemas"]["ObservationsResponseDto"];
export const DAILY_CHART_TIME_ZONE = "Europe/Madrid";
const DAY = 86_400_000;

export function chartDay(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: DAILY_CHART_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  return ["year", "month", "day"]
    .map((type) => parts.find((part) => part.type === type)!.value)
    .join("-");
}

// Stable, interleaved indicators give topics a turn before regional variants.
export function dailySeries(series: Series[], day: string): Series | null {
  const groups = new Map<string, Series[]>();
  const unique = new Map(series.map((s) => [s.id, s]));
  for (const s of [...unique.values()].sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  )) {
    if (
      !s.firstAvailable ||
      !s.lastAvailable ||
      s.firstAvailable >= s.lastAvailable
    )
      continue;
    const group = groups.get(s.indicatorId) ?? [];
    group.push(s);
    groups.set(s.indicatorId, group);
  }
  const buckets = [...groups.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, items]) => items);
  const rotation: Series[] = [];
  for (let i = 0; buckets.some((bucket) => i < bucket.length); i++) {
    for (const bucket of buckets) if (bucket[i]) rotation.push(bucket[i]!);
  }
  const index = Math.floor(Date.parse(`${day}T00:00:00Z`) / DAY);
  return rotation.length ? rotation[index % rotation.length]! : null;
}

export async function dailyCatalog(signal: AbortSignal): Promise<Series[]> {
  const items: Series[] = [];
  let cursor: string | null = null;
  // Bound homepage traffic even with a large catalog. Public API only.
  for (let page = 0; page < 5; page++) {
    const params = new URLSearchParams({ limit: "200" });
    if (cursor) params.set("cursor", cursor);
    const result: { items: Series[]; nextCursor: string | null } =
      await requestJson(`/series?${params}`, signal);
    items.push(...result.items);
    cursor = result.nextCursor;
    if (!cursor) break;
  }
  return items;
}

function nextPeriod(start: string, frequency: string) {
  const next = new Date(`${start}T00:00:00Z`);
  if (frequency === "annual") next.setUTCFullYear(next.getUTCFullYear() + 1);
  else if (frequency === "monthly" || frequency === "quarterly")
    next.setUTCMonth(next.getUTCMonth() + (frequency === "monthly" ? 1 : 3));
  else next.setUTCDate(next.getUTCDate() + (frequency === "weekly" ? 7 : 1));
  return next.toISOString().slice(0, 10);
}

export function dailyWindow(series: Series) {
  const last = new Date(`${series.lastAvailable}T00:00:00Z`);
  const end = nextPeriod(series.lastAvailable!, series.frequency);
  // Calendar-year boundaries, bounded to <= 1,828 daily points.
  const years = series.frequency === "annual" ? 10 : 5;
  const start = `${last.getUTCFullYear() - years + 1}-01-01`;
  return {
    from: series.firstAvailable! > start ? series.firstAvailable! : start,
    to: end,
  };
}

export async function dailyObservations(series: Series, signal: AbortSignal) {
  const params = new URLSearchParams({ ...dailyWindow(series), limit: "2000" });
  const result = await requestJson<Observations>(
    `/series/${encodeURIComponent(series.id)}/observations?${params}`,
    signal,
  );
  // Never silently label a truncated observation page as the full window.
  if (result.nextCursor) throw new Error("Incomplete daily chart");
  return result;
}

// Shared chart/table presentation; every value and revision comes from the API.
export function dailyResult(data: Observations): Comparison {
  const rows = new Map(data.observations.map((o) => [o.periodStart, o]));
  const periods: Comparison["periods"] = [];
  let start = data.observations[0]?.periodStart;
  const last = data.observations.at(-1)?.periodStart;
  while (start && last && start <= last) {
    const observation = rows.get(start) ?? null;
    const end =
      observation?.periodEnd ?? nextPeriod(start, data.series.frequency);
    periods.push({
      periodStart: start,
      periodEnd: end,
      values: [{ value: observation?.value ?? null, observation }],
    });
    start = end;
  }
  return {
    mode: "level",
    ...dailyWindow(data.series),
    unit: data.series.unit,
    basePeriod: null,
    snapshotAt: data.snapshotAt,
    alignment: "canonical-calendar-union",
    series: [{ metadata: data.series, baseline: null }],
    warnings: [...new Set([...data.series.warnings, ...data.warnings])],
    periods,
  };
}
