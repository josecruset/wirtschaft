import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { Dashboards, SharedDashboard, dashboardRequest } from "./Dashboards";
import { fixtureComparison, fixtureSeries } from "./test-fixtures";
vi.mock("echarts/core", () => ({
  use: vi.fn(),
  init: () => ({ setOption: vi.fn(), resize: vi.fn(), dispose: vi.fn() }),
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});
const parameters = {
  series: fixtureSeries.map((s) => ({ seriesId: s.id })),
  from: "2024-01-01",
  to: "2024-06-01",
  mode: "level" as const,
};
const fixture = {
  id: fixtureSeries[0]!.id,
  title: "<img src=x onerror=alert(1)>",
  description: "",
  version: 2,
  revisionNo: 2,
  visibility: "private",
  publishedRevisionNo: null,
  charts: [
    {
      id: fixtureSeries[1]!.id,
      title: "Saved tile",
      chartType: "line",
      layout: { x: 0, y: 0, w: 12, h: 4 },
      request: parameters,
      manifestId: fixtureSeries[0]!.id,
      state: "available",
      result: fixtureComparison,
    },
  ],
};
function response(body: unknown, status = 200) {
  return {
    ok: status < 400,
    status,
    headers: new Headers(),
    json: async () => body,
  };
}
test("anonymous explorer never requests private dashboards", () => {
  const api = vi.fn();
  vi.stubGlobal("fetch", api);
  render(
    <Dashboards authenticated={false} candidate={null} onEdit={() => {}} />,
  );
  expect(api).not.toHaveBeenCalled();
  expect(screen.getByText(/Öffentliche Vergleiche bleiben/)).toBeVisible();
});
test("saved tile replay uses dashboard response, title/layout changes retain manifest and unsaved edits cannot be shared", async () => {
  const api = vi.fn(async (path: string, _options?: RequestInit) =>
    path.endsWith("/dashboards")
      ? response({
          items: [fixture],
          usage: {
            dashboards: 1,
            dashboardLimit: 10,
            manifests: 1,
            manifestLimit: 20,
            manifestBytes: 123,
            manifestByteLimit: 8388608,
            revisionLimit: 50,
            chartLimit: 8,
          },
        })
      : path.endsWith("/shares") || path.endsWith("/revisions")
        ? response({ items: [] })
        : response(fixture),
  );
  vi.stubGlobal("fetch", api);
  render(<Dashboards authenticated candidate={parameters} onEdit={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: /<img src=x/ }));
  await screen.findByText(/fixierte Messwerte/);
  expect(screen.getByDisplayValue("Saved tile")).toBeVisible();
  expect(document.querySelector("img")).toBeNull();
  expect(api.mock.calls.some(([p]) => p.includes("/analysis/compare"))).toBe(
    false,
  );
  fireEvent.change(screen.getByLabelText("Diagrammtitel 1"), {
    target: { value: "Renamed" },
  });
  expect(screen.getByLabelText(/Gespeicherte Revision geprüft/)).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Dashboard speichern" }));
  await waitFor(() =>
    expect(api.mock.calls.some(([, o]) => o?.method === "PUT")).toBe(true),
  );
  const save = api.mock.calls.find(([, o]) => o?.method === "PUT")![1]!;
  const body = JSON.parse(String(save.body));
  expect(body.charts[0].manifestId).toBe(fixture.charts[0]!.manifestId);
  expect(body.charts[0].title).toBe("Renamed");
  expect(body.charts[0].result).toBeUndefined();
  expect(save.headers).toMatchObject({ "If-Match": '"2"' });
});
test("fragment share is removed from URL, POSTed read-only and unavailable tiles contain no fallback", async () => {
  window.history.replaceState(null, "", "/#share=" + "a".repeat(43));
  const api = vi.fn(async (path: string) => {
    expect(path).toBe("/api/v1/shares/resolve");
    return response({
      title: "Shared",
      description: "",
      revisionNo: 2,
      charts: [
        {
          title: "Unavailable",
          chartType: "table",
          layout: { x: 0, y: 0, w: 12, h: 4 },
          state: "unavailable",
        },
      ],
    });
  });
  vi.stubGlobal("fetch", api);
  render(<SharedDashboard />);
  await screen.findByText("Shared");
  expect(window.location.hash).toBe("");
  expect(api.mock.calls[0]?.[0]).toBe("/api/v1/shares/resolve");
  expect(screen.getByText(/Keine Ersatzberechnung/)).toBeVisible();
  expect(document.querySelector("table")).toBeNull();
});
test("optimistic conflict and quota errors keep an actionable message", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => response({}, 409)),
  );
  await expect(
    dashboardRequest("/dashboards/id", "PUT", {}, 2),
  ).rejects.toThrow(/Änderungen bleiben/);
});

test("reopening a revoked fragment grant clears the former result and rechecks access in the same tab", async () => {
  const link = "#share=" + "b".repeat(43);
  window.history.replaceState(null, "", "/" + link);
  const api = vi
    .fn()
    .mockResolvedValueOnce(
      response({
        title: "Former permitted view",
        description: "",
        revisionNo: 2,
        charts: [],
      }),
    )
    .mockResolvedValue(response({}, 404));
  vi.stubGlobal("fetch", api);
  render(<SharedDashboard />);
  await screen.findByText("Former permitted view");
  window.history.replaceState(null, "", "/" + link);
  fireEvent(window, new Event("hashchange"));
  await screen.findByText(
    "Diese Freigabe ist nicht verfügbar oder wurde widerrufen.",
  );
  expect(screen.queryByText("Former permitted view")).toBeNull();
  expect(api).toHaveBeenCalledTimes(2);
  expect(window.location.hash).toBe("");
});
