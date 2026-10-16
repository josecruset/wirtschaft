import { describe, expect, it } from "vitest";
import { pilotRequest } from "./PilotDashboard";
import { fixtureSeries } from "./test-fixtures";
const series = [
  "prc_hicp_minr",
  "une_rt_m",
  "une_rt_m_nsa",
  "demo_find",
  "demo_pjan",
  "LNS14000000",
].flatMap((dataset) =>
  (dataset === "LNS14000000" ? ["US"] : ["DE", "ES"]).map((region, i) => ({
    ...fixtureSeries[i]!,
    id: dataset + region,
    region: { ...fixtureSeries[i]!.region, code: region },
    dataset: { ...fixtureSeries[i]!.dataset, externalCode: dataset },
  })),
);
describe("official pilot statistical safeguards", () => {
  it("uses same-country NSA labour rates with the unadjusted HICP without interpolation", () => {
    const r = pilotRequest(series, "scatter", "2024-01-01", "2026-10-01", "ES");
    expect(r.kind).toBe("analysis");
    if (r.kind !== "analysis") throw new Error();
    expect(r.body.inputs).toEqual([
      { seriesId: "prc_hicp_minrES", axis: "left", aggregation: "none" },
      { seriesId: "une_rt_m_nsaES", axis: "left", aggregation: "none" },
    ]);
    expect(r.body.alignment).toEqual({ policy: "exact", frequency: "monthly" });
  });
  it("keeps US CPS on an independent axis and never sends it to strict same-definition comparison", () => {
    const r = pilotRequest(
      series,
      "unemployment",
      "2024-01-01",
      "2026-10-01",
      "DE",
    );
    expect(r.kind).toBe("analysis");
    if (r.kind !== "analysis") throw new Error();
    expect(r.body.mode).toBe("dual-axis");
    expect(r.body.inputs[2]).toEqual({
      seriesId: "LNS14000000US",
      axis: "right",
      aggregation: "none",
    });
    expect(r.body.correlate).toBe(false);
  });
  it("fails closed for unavailable series instead of inventing data or silently substituting SA", () => {
    expect(() =>
      pilotRequest(
        series.filter((s) => s.dataset.externalCode !== "une_rt_m_nsa"),
        "scatter",
        "2024-01-01",
        "2026-10-01",
        "DE",
      ),
    ).toThrow(/nicht freigegeben/);
  });
});
