import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
  act,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import { DailyChart } from "./DailyChart";
import { fixtureObservations, fixtureSeries } from "./test-fixtures";
vi.mock("echarts/core", () => ({
  use: vi.fn(),
  init: () => ({ setOption: vi.fn(), resize: vi.fn(), dispose: vi.fn() }),
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
function mount() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    <QueryClientProvider client={client}>
      <DailyChart />
    </QueryClientProvider>,
  );
}
function mockApi(status = 200, empty = false) {
  const fetch = vi.fn(async (path: string) => {
    const observation = path.includes("/observations?");
    const series =
      fixtureSeries.find((s) => path.includes(s.id)) ?? fixtureSeries[0]!;
    return {
      ok: !observation || status === 200,
      status: observation ? status : 200,
      headers: new Headers(),
      json: async () =>
        observation
          ? status === 200
            ? fixtureObservations(series)
            : {}
          : { items: empty ? [] : fixtureSeries, nextCursor: null },
    };
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}
test("automatically renders a real API chart with exact values, source and revision details", async () => {
  const fetch = mockApi();
  mount();
  expect(
    await screen.findByRole("img", { name: /^Chart des Tages:/ }),
  ).toBeInTheDocument();
  expect(screen.getByText(/100.1234567890/)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Zur Datenquelle" })).toHaveAttribute(
    "href",
    "https://example.invalid/source",
  );
  expect(screen.queryByRole("table")).not.toBeInTheDocument();
  fireEvent.click(
    screen.getByRole("button", { name: "Originalwerte und Quellen anzeigen" }),
  );
  expect(
    within(screen.getByRole("table")).getAllByText("100.1234567890"),
  ).toHaveLength(2);
  expect(screen.getAllByText(/Revision 1/)).toHaveLength(2);
  expect(
    fetch.mock.calls.every(([path]) =>
      /^\/api\/v1\/series(?:\?|\/)/.test(path),
    ),
  ).toBe(true);
  expect(localStorage.length).toBe(0);
  expect(sessionStorage.length).toBe(0);
});
test.each([403, 404, 429, 503])(
  "denied/withdrawn/error %s never renders a stale chart or retries automatically",
  async (status) => {
    const fetch = mockApi(status);
    mount();
    expect(
      await screen.findByText(
        /Der Chart des Tages ist derzeit nicht verfügbar/,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(2);
    mockApi();
    fireEvent.click(
      screen.getByRole("button", { name: "Tageschart erneut laden" }),
    );
    expect(await screen.findByRole("img")).toBeInTheDocument();
  },
);
test("empty public catalog cannot fall back to private dashboards or invented values", async () => {
  const fetch = mockApi(200, true);
  mount();
  expect(
    await screen.findByText(/Noch keine veröffentlichten Zeitreihen/),
  ).toBeInTheDocument();
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("img")).not.toBeInTheDocument();
});
test.each([0, 1])(
  "%s non-null measurements cannot be presented as a trend",
  async (count) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string) => {
        const data = fixtureObservations();
        data.observations = data.observations.map((o, i) =>
          i < count ? o : { ...o, value: null, status: "missing" },
        );
        return {
          ok: true,
          json: async () =>
            path.includes("/observations?")
              ? data
              : { items: fixtureSeries, nextCursor: null },
        };
      }),
    );
    mount();
    expect(
      await screen.findByText(/nicht genügend Messwerte/),
    ).toBeInTheDocument();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  },
);
test("an open page rotates after midnight and discards the previous chart details", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-02T22:59:59Z"));
  const fetch = mockApi();
  mount();
  await screen.findByRole("img");
  const first = screen.getByRole("heading", { level: 2 }).textContent;
  fireEvent.click(
    screen.getByRole("button", { name: "Originalwerte und Quellen anzeigen" }),
  );
  vi.setSystemTime(new Date("2026-11-02T23:00:00Z"));
  act(() => window.dispatchEvent(new Event("focus")));
  await waitFor(() =>
    expect(screen.getByRole("heading", { level: 2 }).textContent).not.toBe(
      first,
    ),
  );
  await screen.findByRole("img");
  expect(screen.queryByRole("table")).not.toBeInTheDocument();
  expect(fetch).toHaveBeenCalledTimes(4);
});
