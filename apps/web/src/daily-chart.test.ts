import { afterEach, expect, test, vi } from "vitest";
import {
  chartDay,
  dailyCandidate,
  dailyObservations,
  dailyResult,
  dailySeries,
  dailyWindow,
} from "./daily-chart";
import { fixtureObservations, fixtureSeries } from "./test-fixtures";
afterEach(() => vi.unstubAllGlobals());

test("one shared day changes at local midnight through both DST transitions", () => {
  for (const [instant, expected] of [
    ["2026-11-02T22:59:59Z", "2026-11-02"],
    ["2026-11-02T23:00:00Z", "2026-11-03"],
    ["2026-03-28T23:00:00Z", "2026-03-29"],
    ["2026-03-29T21:59:59Z", "2026-03-29"],
    ["2026-03-29T22:00:00Z", "2026-03-30"],
    ["2026-10-24T22:00:00Z", "2026-10-25"],
    ["2026-10-25T22:59:59Z", "2026-10-25"],
    ["2026-10-25T23:00:00Z", "2026-10-26"],
  ])
    expect(chartDay(new Date(instant!))).toBe(expected);
});

test("rotation is order independent, changes daily and gives every indicator a turn", () => {
  const extra = {
    ...fixtureSeries[0]!,
    id: "extra-series",
    indicatorId: "other-indicator",
  };
  const candidates = [...fixtureSeries, extra];
  const picks = Array.from(
    { length: 3 },
    (_, i) => dailySeries(candidates, `2026-11-0${i + 1}`)!.id,
  );
  expect(new Set(picks).size).toBe(3);
  expect(dailySeries(candidates, "2026-11-01")!.id).toBe(
    dailySeries([...candidates].reverse(), "2026-11-01")!.id,
  );
  expect(dailySeries([...candidates, extra], "2026-11-01")!.id).toBe(picks[0]);
  expect(dailySeries([], "2026-11-01")).toBeNull();
  expect(
    dailySeries([{ ...extra, firstAvailable: null }], "2026-11-01"),
  ).toBeNull();
  expect(
    dailySeries(
      [{ ...extra, firstAvailable: extra.lastAvailable }],
      "2026-11-01",
    ),
  ).toBeNull();
  expect(dailySeries([extra], "2026-11-01")!.id).toBe(extra.id);
});

test("period bounds include the latest date, leap days and bounded long histories", () => {
  expect(dailyWindow(fixtureSeries[0]!)).toEqual({
    from: "2024-01-01",
    to: "2024-04-01",
  });
  expect(
    dailyWindow({
      ...fixtureSeries[0]!,
      firstAvailable: "1980-01-01",
      lastAvailable: "2024-02-29",
      frequency: "daily",
    }),
  ).toEqual({ from: "2020-01-01", to: "2024-03-01" });
  expect(
    dailyWindow({
      ...fixtureSeries[0]!,
      firstAvailable: "1980-01-01",
      lastAvailable: "2026-01-01",
      frequency: "annual",
    }),
  ).toEqual({ from: "2017-01-01", to: "2027-01-01" });
});

test("daily lookup uses one bounded regional page, even if more pages exist", async () => {
  const fetch = vi.fn(async () => ({
    ok: true,
    json: async () => ({
      items: fixtureSeries,
      nextCursor: "opaque",
    }),
  }));
  vi.stubGlobal("fetch", fetch);
  const signal = new AbortController().signal;
  expect(await dailyCandidate("2026-11-01", signal)).not.toBeNull();
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith(
    expect.stringMatching(/^\/api\/v1\/series\?limit=32&region=[A-Z]+$/),
    expect.objectContaining({ signal, cache: "no-store" }),
  );
  await dailyCandidate("2026-11-02", signal);
  expect(fetch.mock.calls[0]).not.toEqual(fetch.mock.calls[1]);
});

test("a sparse regional page gets one public fallback, but a denied request fails closed", async () => {
  const fetch = vi.fn(async () => ({
    ok: true,
    json: async () => ({ items: fixtureSeries }),
  }));
  fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ items: [] }) });
  vi.stubGlobal("fetch", fetch);
  const signal = new AbortController().signal;
  expect(await dailyCandidate("2026-11-01", signal)).not.toBeNull();
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch).toHaveBeenLastCalledWith(
    "/api/v1/series?limit=32",
    expect.objectContaining({ signal, cache: "no-store" }),
  );
  const denied = vi.fn(async () => ({
    ok: false,
    status: 403,
    headers: new Headers(),
    json: async () => ({}),
  }));
  vi.stubGlobal("fetch", denied);
  await expect(dailyCandidate("2026-11-01", signal)).rejects.toMatchObject({
    status: 403,
  });
  expect(denied).toHaveBeenCalledTimes(1);
});

test("observations keep original values and explicit gaps, reject truncated pages", async () => {
  const data = fixtureObservations();
  data.observations[1]!.periodStart = "2024-03-01";
  data.observations[1]!.periodEnd = "2024-04-01";
  const result = dailyResult(data);
  expect(result.periods).toHaveLength(3);
  expect(result.periods[0]!.values[0]!.value).toBe("100.1234567890");
  expect(result.periods[1]!.values[0]).toEqual({
    value: null,
    observation: null,
  });
  expect(result.periods[2]!.values[0]!.observation).toEqual(
    data.observations[1],
  );
  const fetch = vi.fn(async () => ({
    ok: true,
    json: async () => ({ ...data, nextCursor: "more" }),
  }));
  vi.stubGlobal("fetch", fetch);
  await expect(
    dailyObservations(fixtureSeries[0]!, new AbortController().signal),
  ).rejects.toThrow("Incomplete");
  expect(fetch).toHaveBeenCalledTimes(1);
});
