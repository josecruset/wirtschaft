import { test, expect, vi, afterEach } from "vitest";
import {
  cleanup,
  render,
  screen,
  fireEvent,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PublicPortal, matchingIndicators, examples } from "./PublicPortal";
import { publicCatalog } from "./publicCatalog";
import { fixtureSeries } from "./test-fixtures";
vi.mock("./ComparisonChart", () => ({
  ComparisonChart: () => <div>Reales Diagramm</div>,
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
test("complete catalog follows pagination beyond the old 100 series and rejects repeating cursors", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({ items: [fixtureSeries[0]], nextCursor: "next" }),
    })
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({ items: [fixtureSeries[1]], nextCursor: null }),
    });
  vi.stubGlobal("fetch", fetch);
  expect(await publicCatalog()).toHaveLength(2);
  expect(fetch.mock.calls[1]![0]).toContain("cursor=next");
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ items: [], nextCursor: "repeat" }),
    }),
  );
  await expect(publicCatalog()).rejects.toThrow(/vollständig/);
});
test("catalog search combines subject, country, source and frequency rather than inflating country counts", () => {
  const series = fixtureSeries.map((s) => ({
    ...s,
    indicator: {
      ...s.indicator,
      name: "Reales BIP",
      code: "WB:GDP",
      category: "Wirtschaftsleistung",
    },
  }));
  expect(
    matchingIndicators(series, {
      q: "BIP",
      category: "Wirtschaftsleistung",
      country: "DE",
      source: "",
      frequency: "",
    }),
  ).toHaveLength(1);
  expect(
    matchingIndicators(series, {
      q: "BIP",
      category: "Wohnen",
      country: "",
      source: "",
      frequency: "",
    }),
  ).toHaveLength(0);
  expect(new Set(examples.map((e) => e.id)).size).toBe(6);
});
test("anonymous landing presents six examples and searchable catalog without requiring an account", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ items: [], nextCursor: null }),
    }),
  );
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <PublicPortal />
    </QueryClientProvider>,
  );
  const footer = within(screen.getByRole("contentinfo"));
  expect(footer.getByText(/Autor: José Cruset/)).toBeInTheDocument();
  for (const [name, href] of [
    ["Politik", "https://politik.cruset.com"],
    ["LinkedIn", "https://www.linkedin.com/in/josecruset/"],
    ["X", "https://x.com/josecruset"],
    ["GitHub-Repo", "https://github.com/josecruset/wirtschaft"],
  ]) {
    expect(footer.getByRole("link", { name })).toHaveAttribute("href", href);
  }
  expect(
    screen.getByRole("heading", { name: "Die Welt in Zahlen verstehen." }),
  ).toBeInTheDocument();
  expect(
    screen
      .getByRole("navigation", { name: "Beispieldashboards" })
      .querySelectorAll("button"),
  ).toHaveLength(6);
  fireEvent.change(await screen.findByLabelText("Kennzahl suchen"), {
    target: { value: "Schulden" },
  });
  expect(
    await screen.findByText(/Derzeit sind keine Kennzahlen veröffentlicht/),
  ).toBeInTheDocument();
});
