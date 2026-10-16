import { test, expect, vi, afterEach } from "vitest";
import {
  render,
  screen,
  fireEvent,
  waitFor,
  cleanup,
} from "@testing-library/react";
import { AccountManagement } from "./AccountManagement";
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
test("account export requests all owner sections with CSRF and only downloads after every page succeeds", async () => {
  const fetch = vi
    .fn()
    .mockImplementation(async (_url: string, options: RequestInit) => ({
      ok: true,
      text: async () =>
        JSON.stringify({
          section: JSON.parse(String(options.body)).section,
          items: [],
          nextCursor: null,
        }),
    }));
  vi.stubGlobal("fetch", fetch);
  const created = vi.fn().mockReturnValue("blob:private-export");
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    value: created,
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    value: vi.fn(),
  });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  render(
    <AccountManagement getCsrf={() => "synthetic-csrf"} onClosed={vi.fn()} />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Kontodaten herunterladen" }),
  );
  await screen.findByText(/Ihre Kontodaten wurden heruntergeladen/);
  expect(fetch).toHaveBeenCalledTimes(7);
  expect(created).toHaveBeenCalledTimes(1);
  expect(
    fetch.mock.calls.every(
      (c) =>
        (c[1] as RequestInit).headers &&
        ((c[1] as RequestInit).headers as Record<string, string>)[
          "X-CSRF-Token"
        ] === "synthetic-csrf",
    ),
  ).toBe(true);
});
test("an incomplete export never creates a download; closure requires current password and reports a request rather than completed erasure", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce({ ok: false, status: 503 })
    .mockResolvedValueOnce({ ok: false, status: 401 })
    .mockResolvedValueOnce({ ok: true, status: 204 });
  vi.stubGlobal("fetch", fetch);
  const closed = vi.fn();
  const created = vi.fn();
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    value: created,
  });
  render(
    <AccountManagement getCsrf={() => "synthetic-csrf"} onClosed={closed} />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Kontodaten herunterladen" }),
  );
  await screen.findByText(/vollständige Export konnte nicht geladen/);
  expect(created).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Konto schließen und Löschung beantragen"));
  const password = screen.getByLabelText("Aktuelles Passwort");
  fireEvent.change(password, { target: { value: "Synthetic-Password-2026" } });
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.submit(password.closest("form")!);
  await screen.findByText(/Konto wurde nicht geschlossen/);
  expect(closed).not.toHaveBeenCalled();
  fireEvent.change(password, { target: { value: "Synthetic-Password-2026" } });
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.submit(password.closest("form")!);
  await waitFor(() => expect(closed).toHaveBeenCalledTimes(1));
  expect(
    screen.getByText(/noch keine vollständige Datenlöschung/),
  ).toBeInTheDocument();
});
