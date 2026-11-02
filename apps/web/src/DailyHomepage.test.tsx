import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { App } from "./App";
import { fixtureObservations, fixtureSeries, indicator } from "./test-fixtures";
vi.mock("echarts/core", () => ({
  use: vi.fn(),
  init: () => ({ setOption: vi.fn(), resize: vi.fn(), dispose: vi.fn() }),
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});
function mockApi() {
  const fetch = vi.fn(async (path: string) => ({
    ok: !path.endsWith("/users/me"),
    status: path.endsWith("/users/me") ? 401 : 200,
    headers: new Headers(),
    json: async () =>
      path.includes("/observations?")
        ? fixtureObservations(fixtureSeries.find((s) => path.includes(s.id))!)
        : {
            items: path.split("?")[0]!.endsWith("/series")
              ? fixtureSeries
              : path.includes("/indicators")
                ? [indicator]
                : [],
            nextCursor: null,
          },
  }));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}
test("the actual root route renders the daily chart before the existing examples and catalog without private requests", async () => {
  window.history.replaceState(null, "", "/");
  const fetch = mockApi();
  render(<App />);
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
    "Die Welt in Zahlen verstehen.",
  );
  await screen.findByRole("img", { name: /^Chart des Tages:/ });
  const daily = document.querySelector(".daily-chart")!;
  const examples = screen.getByRole("navigation", {
    name: "Beispieldashboards",
  });
  expect(
    daily.compareDocumentPosition(examples) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(within(examples).getAllByRole("button")).toHaveLength(6);
  expect(
    screen.getByRole("link", { name: "Eigene Reihen entdecken →" }),
  ).toHaveAttribute("href", "#katalog");
  expect(document.querySelector("#katalog")).toBeInTheDocument();
  expect(
    fetch.mock.calls.every(([path]) =>
      /^\/api\/v1\/series(?:\?|\/)/.test(path),
    ),
  ).toBe(true);
});
test("the explorer route retains its own workflow instead of receiving the homepage panel", async () => {
  window.history.replaceState(null, "", "/explorer");
  mockApi();
  render(<App />);
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
    "Wirtschafts- und Sozialdaten entdecken.",
  );
  expect(await screen.findAllByRole("checkbox")).toHaveLength(2);
  expect(document.querySelector(".daily-chart")).toBeNull();
});
