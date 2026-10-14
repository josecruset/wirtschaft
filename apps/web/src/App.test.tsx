import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { App } from "./App";
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
test("anonymous placeholder shows actual API readiness", async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValue({ ok: true, json: async () => ({ status: "ok" }) });
  vi.stubGlobal("fetch", fetchMock);
  render(<App />);
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
    "Wirtschafts- und Sozialdaten",
  );
  expect(
    await screen.findByText("API und Datenbank sind bereit."),
  ).toBeInTheDocument();
  expect(fetchMock).toHaveBeenCalledWith(
    "/api/v1/health",
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  );
});
test.each([
  { ok: false, json: async () => ({ status: "ok" }) },
  { ok: true, json: async () => ({ status: "unavailable" }) },
])(
  "HTTP or contract failures are never displayed as ready",
  async (response) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
    render(<App />);
    expect(
      await screen.findByText("API derzeit nicht erreichbar."),
    ).toBeInTheDocument();
  },
);
test("network failure produces accessible outage status", async () => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
  render(<App />);
  expect(await screen.findByRole("status")).toHaveTextContent(
    "API derzeit nicht erreichbar.",
  );
});
