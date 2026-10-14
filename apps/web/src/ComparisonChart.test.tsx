import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { ComparisonChart, chartOption } from "./ComparisonChart";
import { fixtureComparison } from "./test-fixtures";
import { safeUrl } from "./comparison";
const dispose = vi.fn();
vi.mock("echarts/core", () => ({
  use: vi.fn(),
  init: () => ({
    setOption: vi.fn(),
    resize: vi.fn(),
    dispose: () => dispose(),
  }),
}));
afterEach(cleanup);
test("chart has visible gaps, distinct styles, rich-text tooltip and exact decimal strings in table", () => {
  const option = chartOption(fixtureComparison);
  expect(option.series[1]!.data[1]).toBeNull();
  expect(option.series.every((s) => !s.connectNulls)).toBe(true);
  expect(option.tooltip.renderMode).toBe("richText");
  expect(option.tooltip.formatter([{ dataIndex: 1 }])).toContain(
    "Spain: Lücke",
  );
  render(<ComparisonChart result={fixtureComparison} chartType="line" />);
  expect(screen.getAllByText("100.1234567890")).toHaveLength(3);
  cleanup();
  expect(dispose).toHaveBeenCalled();
});
test("source labels are escaped and non-HTTP links cannot become executable URLs", () => {
  const malicious = structuredClone(fixtureComparison);
  malicious.series[0]!.metadata.indicator.name =
    '<img src=x onerror="alert(1)">';
  malicious.series[0]!.metadata.dataset.sourceUrl = "javascript:alert(1)";
  render(<ComparisonChart result={malicious} chartType="table" />);
  expect(screen.getAllByText(/<img src=x/).length).toBeGreaterThan(0);
  expect(document.querySelector("img")).toBeNull();
  expect(safeUrl("javascript:alert(1)")).toBeUndefined();
  expect(safeUrl("data:text/html,x")).toBeUndefined();
});
