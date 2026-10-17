import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { Account } from "./Account";
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});
const user = {
  id: "synthetic",
  username: "alice",
  email: "alice@example.invalid",
  emailVerified: true,
  expiresAt: "2030-01-01T00:00:00Z",
};
test("loads session on reload and handles refresh/logout with CSRF cookie, no persisted secrets", async () => {
  document.cookie = "wirtschaft_csrf=synthetic-csrf; Path=/";
  const fetch = vi.fn(async (path: string) => ({
    ok: true,
    status: path.endsWith("/logout") ? 204 : 200,
    json: async () => user,
    headers: new Headers(),
  }));
  vi.stubGlobal("fetch", fetch);
  render(<Account />);
  await screen.findByText("Konto: alice");
  fireEvent.click(screen.getByRole("button", { name: "Session erneuern" }));
  await waitFor(() =>
    expect(fetch).toHaveBeenCalledWith(
      "/api/v1/auth/refresh",
      expect.objectContaining({
        credentials: "same-origin",
        headers: expect.objectContaining({ "X-CSRF-Token": "synthetic-csrf" }),
      }),
    ),
  );
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Session erneuern" }),
    ).not.toBeDisabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: /^Abmelden$/ }));
  await screen.findByText("Sie sind abgemeldet.");
  expect(localStorage.length).toBe(0);
  expect(sessionStorage.length).toBe(0);
});
test("captures fragment, clears URL before requests, never automatically consumes one-time token", async () => {
  const secret = "A".repeat(43);
  window.history.replaceState(null, "", "/#verify=" + secret);
  const fetch = vi.fn(async (_path: string, _options?: RequestInit) => ({
    ok: false,
    status: 401,
  }));
  vi.stubGlobal("fetch", fetch);
  render(<Account />);
  expect(window.location.hash).toBe("");
  expect(screen.getByLabelText("Einmaliger Code")).toHaveValue(secret);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0]?.length).toBe(2);
});
test("failed login uses generic verification guidance and does not retry", async () => {
  const fetch = vi.fn(async (_path: string, _options?: RequestInit) => ({
    ok: false,
    status: 401,
  }));
  vi.stubGlobal("fetch", fetch);
  render(<Account />);
  fireEvent.change(screen.getByLabelText("E-Mail oder Benutzername"), {
    target: { value: "alice" },
  });
  fireEvent.change(screen.getByLabelText("Passwort"), {
    target: { value: "Synthetic-Password-2026" },
  });
  fireEvent.submit(screen.getByLabelText("Passwort").closest("form")!);
  await screen.findByText(/Anmeldung fehlgeschlagen/);
  expect(fetch).toHaveBeenCalledTimes(2);
});

test("registration explains gateway failures and keeps entered values for retry", async () => {
  const fetch = vi.fn(async (path: string) => ({
    ok: false,
    status: path.endsWith("/register") ? 502 : 401,
  }));
  vi.stubGlobal("fetch", fetch);
  window.history.replaceState(null, "", "/explorer#konto");
  render(<Account />);
  fireEvent.click(screen.getByRole("button", { name: "Registrieren" }));
  fireEvent.change(screen.getByLabelText("Benutzername"), {
    target: { value: "alice" },
  });
  fireEvent.change(screen.getByLabelText("E-Mail"), {
    target: { value: "alice@example.invalid" },
  });
  fireEvent.change(screen.getByLabelText("Passwort"), {
    target: { value: "Synthetic-Password-2026" },
  });
  fireEvent.submit(screen.getByLabelText("Passwort").closest("form")!);
  await screen.findByText(/Kontodienst derzeit nicht verfügbar/);
  expect(screen.getByLabelText("Benutzername")).toHaveValue("alice");
  expect(screen.getByLabelText("E-Mail")).toHaveValue("alice@example.invalid");
  expect(screen.getByLabelText("Passwort")).toHaveValue(
    "Synthetic-Password-2026",
  );
  expect(fetch).toHaveBeenCalledTimes(2);
});
