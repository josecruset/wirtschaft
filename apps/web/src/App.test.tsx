import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { App } from "./App";
import { fixtureComparison, fixtureSeries, indicator } from "./test-fixtures";
vi.mock("echarts/core", () => ({
  use: vi.fn(),
  init: () => ({ setOption: vi.fn(), resize: vi.fn(), dispose: vi.fn() }),
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
function mockApi({ empty = false, status = 200 } = {}) {
  const fn = vi.fn(async (path: string, options?: RequestInit) => {
    if (path.endsWith("/users/me"))
      return {
        ok: false,
        status: 401,
        headers: new Headers(),
        json: async () => ({ status: 401 }),
      };
    // The independent homepage feature has its own success/error tests.
    if (path.includes("/observations?"))
      return {
        ok: false,
        status: 404,
        headers: new Headers(),
        json: async () => ({ status: 404 }),
      };
    const route = path.split("?")[0]!;
    const body = route.endsWith("/indicators")
      ? { items: empty ? [] : [indicator], nextCursor: null }
      : route.endsWith("/regions")
        ? {
            items: empty ? [] : fixtureSeries.map((s) => s.region),
            nextCursor: null,
          }
        : route.endsWith("/series")
          ? { items: empty ? [] : fixtureSeries, nextCursor: null }
          : status === 200
            ? fixtureComparison
            : {
                type: "about:blank",
                title: "Rejected",
                status,
                detail:
                  status === 422
                    ? "Einheiten sind nicht kompatibel."
                    : undefined,
              };
    return {
      ok: !options?.body || status === 200,
      status: options?.body ? status : 200,
      headers: new Headers({ "Retry-After": "12" }),
      json: async () => body,
    };
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}
async function choose() {
  const checks = await screen.findAllByRole("checkbox");
  fireEvent.click(checks[0]!);
  fireEvent.click(checks[1]!);
  fireEvent.change(screen.getByLabelText("Von (inklusive)"), {
    target: { value: "2024-01-01" },
  });
  fireEvent.change(screen.getByLabelText("Bis (exklusive)"), {
    target: { value: "2024-03-01" },
  });
}
test("anonymous user chooses arbitrary catalog series, reads exact values/source, changes configuration and removes a series", async () => {
  const fetch = mockApi();
  render(<App />);
  expect(
    screen.getByRole("button", { name: "Vergleich anzeigen" }),
  ).toBeDisabled();
  await choose();
  fireEvent.click(screen.getByRole("button", { name: "Vergleich anzeigen" }));
  const table = await screen.findByRole("table");
  expect(within(table).getAllByText("100.1234567890")).toHaveLength(3);
  expect(
    within(table).getByText("Synthetic confidential value"),
  ).toBeInTheDocument();
  expect(
    screen.getAllByRole("link", { name: "Lizenz: Synthetic fixtures" }),
  ).toHaveLength(2);
  expect(screen.getByRole("img")).toBeInTheDocument();
  const sent = JSON.parse(
    fetch.mock.calls.find(([p]) => p.endsWith("/analysis/compare"))![1]!
      .body as string,
  );
  expect(sent.series.map((s: { seriesId: string }) => s.seriesId)).toEqual(
    fixtureSeries.map((s) => s.id),
  );
  fireEvent.change(screen.getByLabelText("Ansicht"), {
    target: { value: "table" },
  });
  expect(screen.queryByRole("img")).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Von (inklusive)"), {
    target: { value: "2024-02-01" },
  });
  expect(screen.queryByRole("table")).not.toBeInTheDocument(); // Never label old results with new filters.
  fireEvent.click(screen.getByRole("button", { name: "Reihe 1 entfernen" }));
  expect(
    screen.getByRole("button", { name: "Vergleich anzeigen" }),
  ).toBeDisabled();
});
test("empty publication is explained without fabricated series or chart", async () => {
  mockApi({ empty: true });
  render(<App />);
  expect(
    await screen.findByText(/Keine veröffentlichten Reihen/),
  ).toBeInTheDocument();
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  expect(screen.queryByRole("img")).not.toBeInTheDocument();
});
test.each([422, 429, 503])(
  "safe API error %s is visible without automatic retry",
  async (status) => {
    const fetch = mockApi({ status });
    render(<App />);
    await choose();
    fireEvent.click(screen.getByRole("button", { name: "Vergleich anzeigen" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      status === 422
        ? "Einheiten sind nicht kompatibel"
        : status === 429
          ? "12 Sekunden"
          : "Datenbank",
    );
    await waitFor(() =>
      expect(
        fetch.mock.calls.filter(([p]) => p.endsWith("/analysis/compare")),
      ).toHaveLength(1),
    );
  },
);
test("common-base and revision configuration uses typed body and does not persist user state", async () => {
  const fetch = mockApi();
  render(<App />);
  await choose();
  fireEvent.change(screen.getByLabelText("Darstellung"), {
    target: { value: "index" },
  });
  expect(screen.getByLabelText("Basisperiodenbeginn")).toHaveValue(
    "2024-01-01",
  );
  fireEvent.change(screen.getByLabelText(/Datenstand asOf/), {
    target: { value: "2025-01-01T00:00:00Z" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Vergleich anzeigen" }));
  await screen.findByRole("table");
  const sent = JSON.parse(
    fetch.mock.calls.find(([p]) => p.endsWith("/analysis/compare"))![1]!
      .body as string,
  );
  expect(sent).toMatchObject({
    mode: "index",
    basePeriod: "2024-01-01",
    asOf: "2025-01-01T00:00:00Z",
  });
  expect(sent).not.toHaveProperty("chartType");
});

test("network outage gives a manual retry without a retry storm", async () => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
  render(<App />);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Katalog derzeit nicht erreichbar",
  );
  mockApi();
  fireEvent.click(screen.getByRole("button", { name: "Katalog erneut laden" }));
  expect(await screen.findAllByRole("checkbox")).toHaveLength(2);
});
