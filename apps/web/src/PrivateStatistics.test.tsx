import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { PrivateStatistics } from "./PrivateStatistics";
vi.mock("echarts/core", () => ({
  use: vi.fn(),
  init: () => ({ setOption: vi.fn(), resize: vi.fn(), dispose: vi.fn() }),
}));
const user = {
  id: "synthetic-owner",
  username: "synthetic",
  email: "synthetic@example.invalid",
  emailVerified: true,
  expiresAt: "2030-01-01T00:00:00Z",
};
const bundle = {
  publisher: "ifo Institut, München",
  fileVintage: "2026-09",
  retrievedAt: "2026-10-17T00:00:00Z",
  purpose: "Persönliche Information",
  snapshotSha256: "0".repeat(64),
  sources: [],
  blocked: [
    {
      name: "ISM Manufacturing PMI – USA",
      provider: "ISM",
      enabled: false,
      imported: false,
      status: "blocked_rights",
      source: "https://www.ismworld.org",
    },
  ],
  series: [
    {
      name: "Synthetic private series",
      unit: "Index 2015 = 100",
      group: "climate",
      sheet: "Synthetic",
      column: 2,
      source: "https://www.ifo.de",
      data: [{ month: "2026-09", value: "1.23456789" }],
    },
  ],
};
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
test("requires login; renders protected charts, exact table and blocked PMI; logout removes private data", async () => {
  const fetch = vi.fn(async (path: string) => ({
    ok: true,
    status: 200,
    json: async () => (path.endsWith("/users/me") ? user : bundle),
  }));
  vi.stubGlobal("fetch", fetch);
  render(<PrivateStatistics />);
  await screen.findAllByText("Synthetic private series");
  expect(
    screen.getByRole("img", { name: /ifo Zeitreihen: Synthetic/ }),
  ).toBeInTheDocument();
  expect(screen.getByText("1.23456789")).toBeInTheDocument();
  expect(
    screen.getByText(/Messwerte wurden noch nicht importiert/),
  ).toBeInTheDocument();
  expect(fetch).toHaveBeenCalledWith(
    "/api/v1/private/statistics",
    expect.objectContaining({
      credentials: "same-origin",
      cache: "no-store",
      signal: expect.any(AbortSignal),
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: /^Abmelden$/ }));
  await waitFor(() =>
    expect(screen.queryAllByText("Synthetic private series")).toHaveLength(0),
  );
  expect(
    screen.getByText(/Bitte mit Deinem bestätigten Konto anmelden/),
  ).toBeInTheDocument();
  expect(localStorage.length).toBe(0);
  expect(sessionStorage.length).toBe(0);
});
test("ignores late private response after logout", async () => {
  let resolve: (v: unknown) => void = () => {};
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) =>
      path.endsWith("/private/statistics")
        ? new Promise((r) => {
            resolve = r;
          })
        : { ok: true, status: 200, json: async () => user },
    ),
  );
  render(<PrivateStatistics />);
  await screen.findByText("Konto: synthetic");
  fireEvent.click(screen.getByRole("button", { name: /^Abmelden$/ }));
  await screen.findByText(/Bitte mit Deinem bestätigten Konto anmelden/);
  resolve({ ok: true, status: 200, json: async () => bundle });
  await new Promise((r) => setTimeout(r, 10));
  expect(screen.queryAllByText("Synthetic private series")).toHaveLength(0);
});
test("foreign account receives a clear inaccessible message without private chart data", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => ({
      ok: !path.endsWith("/private/statistics"),
      status: path.endsWith("/private/statistics") ? 404 : 200,
      json: async () => user,
    })),
  );
  render(<PrivateStatistics />);
  await screen.findByText(
    "Für dieses Konto sind keine privaten Daten freigeschaltet.",
  );
  expect(
    screen.queryByRole("img", { name: /ifo Zeitreihen/ }),
  ).not.toBeInTheDocument();
});
