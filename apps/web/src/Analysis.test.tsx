import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { AnalysisChart, analysisOption } from "./AnalysisChart";
import { CrossExplorer } from "./CrossExplorer";
import { analysisFixture } from "./analysis-test-fixture";
import { fixtureSeries } from "./test-fixtures";
vi.mock("echarts/core", () => ({
  use: vi.fn(),
  init: () => ({ setOption: vi.fn(), resize: vi.fn(), dispose: vi.fn() }),
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
test("scatter plots retain exact X/Y dates, N, gaps, provenance and safe rich-text tooltips", () => {
  const option = analysisOption(analysisFixture);
  expect(option.series[0]!.type).toBe("scatter");
  expect(option.tooltip.renderMode).toBe("richText");
  expect(option.tooltip.formatter({ dataIndex: 0 })).toContain("2024-02-01");
  render(<AnalysisChart result={analysisFixture} />);
  expect(screen.getByText(/N = 1/)).toBeInTheDocument();
  expect(
    screen.getByRole("table", {
      name: "Vollständige X/Y-Paare mit Zeitversatz",
    }),
  ).toHaveTextContent("100.1234567890");
  expect(screen.getAllByText(/Lizenz: Synthetic fixtures/)).toHaveLength(2);
});
test("explicit dual axes have named units, preserve gaps and resettable scales that do not clip negative values", () => {
  const result = structuredClone(analysisFixture);
  result.mode = "dual-axis";
  result.series[1]!.axis = "right";
  const option = analysisOption(result);
  expect(option.yAxis).toHaveLength(2);
  expect(
    "yAxisIndex" in option.series[1]! && option.series[1]!.yAxisIndex,
  ).toBe(1);
  expect(option.series[1]!.data[1]).toBeNull();
  expect(option.tooltip.formatter([{ dataIndex: 1 }])).toContain("Lücke");
  const axes = analysisOption(result, true).yAxis as {
    min: (v: { min: number }) => number;
  }[];
  expect(axes[0]!.min({ min: -20 })).toBe(-20);
  render(<AnalysisChart result={result} />);
  fireEvent.change(screen.getByLabelText("Achsenbeginn"), {
    target: { value: "zero" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Skalen zurücksetzen" }));
  expect(screen.getByLabelText("Achsenbeginn")).toHaveValue("auto");
});
test("cross-domain builder sends explicit policy, axes, lag, normalization and invalidates old results/candidates on configuration changes", async () => {
  const fetch = vi.fn(async (_path: string, _options?: RequestInit) => ({
    ok: true,
    json: async () => analysisFixture,
  }));
  vi.stubGlobal("fetch", fetch);
  const candidate = vi.fn();
  render(
    <CrossExplorer
      selected={fixtureSeries.map((s) => ({ seriesId: s.id }))}
      metadata={Object.fromEntries(fixtureSeries.map((s) => [s.id, s]))}
      from="2024-01-01"
      to="2024-03-01"
      authenticated={false}
      onCandidate={candidate}
    />,
  );
  expect(
    screen.queryByLabelText("Eigene Formelversion"),
  ).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Analyseansicht"), {
    target: { value: "dual-axis" },
  });
  expect(screen.getByLabelText("Achse Reihe 2")).toHaveValue("right");
  fireEvent.change(screen.getByLabelText("Zeitversatz Y (Zielperioden)"), {
    target: { value: "-1" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Analyse berechnen" }));
  await screen.findByRole("region", { name: "Fachübergreifendes Ergebnis" });
  const body = JSON.parse(fetch.mock.calls[0]![1]!.body as string);
  expect(body.lag).toBe(-1);
  expect(body.inputs[1].axis).toBe("right");
  expect(candidate).toHaveBeenLastCalledWith(body);
  fireEvent.change(screen.getByLabelText("Normalisierung"), {
    target: { value: "index" },
  });
  expect(
    screen.queryByRole("region", { name: "Fachübergreifendes Ergebnis" }),
  ).not.toBeInTheDocument();
  expect(candidate).toHaveBeenLastCalledWith(null);
  expect(screen.getByLabelText("Gemeinsame Analysebasis")).toHaveValue(
    "2024-01-01",
  );
});
test("errors explain unsupported statistical cases and a delayed response cannot overwrite changed configuration", async () => {
  let complete: (v: unknown) => void = () => {};
  vi.stubGlobal(
    "fetch",
    vi.fn(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    ),
  );
  const candidate = vi.fn();
  render(
    <CrossExplorer
      selected={fixtureSeries.map((s) => ({ seriesId: s.id }))}
      metadata={{}}
      from="2024-01-01"
      to="2024-03-01"
      authenticated={false}
      onCandidate={candidate}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Analyse berechnen" }));
  fireEvent.change(screen.getByLabelText("Normalisierung"), {
    target: { value: "zscore" },
  });
  complete({ ok: true, json: async () => analysisFixture });
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Analyse berechnen" }),
    ).toBeEnabled(),
  );
  expect(
    screen.queryByRole("region", { name: "Fachübergreifendes Ergebnis" }),
  ).not.toBeInTheDocument();
  expect(candidate).toHaveBeenLastCalledWith(null);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: false,
      status: 422,
      json: async () => ({ detail: "Gewichte für diese Rate fehlen." }),
    })),
  );
  fireEvent.click(screen.getByRole("button", { name: "Analyse berechnen" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Gewichte für diese Rate fehlen.",
  );
});
test("source names are text and malicious source/license URLs cannot create executable links", () => {
  const r = structuredClone(analysisFixture);
  r.sources[0]!.series.indicator.name = '<img src=x onerror="alert(1)">';
  r.sources[0]!.series.dataset.sourceUrl = "javascript:alert(1)";
  render(<AnalysisChart result={r} chartType="table" />);
  expect(document.querySelector("img")).toBeNull();
  expect(document.querySelector('a[href^="javascript:"]')).toBeNull();
  expect(
    within(
      screen.getByRole("region", { name: "Fachübergreifendes Ergebnis" }),
    ).getAllByText(/<img/).length,
  ).toBeGreaterThan(0);
});
test("catalog changes preserve analysis settings and reordering preserves the chosen X/Y identities", () => {
  const candidate = vi.fn(),
    remove = vi.fn(),
    metadata = Object.fromEntries(fixtureSeries.map((s) => [s.id, s]));
  const props = {
    metadata,
    from: "2024-01-01",
    to: "2024-03-01",
    authenticated: false,
    onCandidate: candidate,
    onRemoveMeasurement: remove,
  };
  const selected = fixtureSeries.map((s) => ({ seriesId: s.id }));
  const view = render(<CrossExplorer {...props} selected={selected} />);
  fireEvent.change(screen.getByLabelText("Normalisierung"), {
    target: { value: "zscore" },
  });
  fireEvent.change(screen.getByLabelText("Zeitversatz Y (Zielperioden)"), {
    target: { value: "-2" },
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Analysereihe 2 nach oben" }),
  );
  expect(screen.getByLabelText("X-Reihe")).toHaveValue("1");
  expect(screen.getByLabelText("Y-Reihe")).toHaveValue("0");
  view.rerender(
    <CrossExplorer
      {...props}
      selected={[
        ...selected,
        { seriesId: "00000000-0000-4000-8000-000000000199" },
      ]}
    />,
  );
  expect(screen.getByLabelText("Normalisierung")).toHaveValue("zscore");
  expect(screen.getByLabelText("Zeitversatz Y (Zielperioden)")).toHaveValue(-2);
  expect(screen.getByLabelText("Aggregation Reihe 3")).toBeInTheDocument();
  fireEvent.click(
    screen.getByRole("button", { name: "Analysereihe 1 entfernen" }),
  );
  expect(remove).toHaveBeenCalledWith(fixtureSeries[1]!.id);
  expect(candidate).toHaveBeenLastCalledWith(null);
});
