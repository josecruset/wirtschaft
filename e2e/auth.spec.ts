import { test, expect } from "@playwright/test";
// Cookie-bearing responses and one-time secrets must never become trace/video artifacts.
test.use({ trace: "off", screenshot: "off", video: "off" });
test("German account flow: registration privacy, login, reload, refresh, revoke and anonymous catalog", async ({
  page,
}) => {
  await page.goto("/explorer");
  await page
    .getByText("Konto · Anmelden oder registrieren", { exact: true })
    .click();
  await page
    .getByRole("button", { name: "Registrieren", exact: true })
    .first()
    .click();
  await page.getByLabel("Benutzername", { exact: true }).fill("browser_signup");
  await page
    .getByLabel("E-Mail", { exact: true })
    .fill("browser-signup@example.invalid");
  await page
    .getByLabel("Passwort", { exact: true })
    .fill("Synthetic-Browser-Password-2026");
  await page
    .getByRole("button", { name: "Registrieren", exact: true })
    .last()
    .click();
  await expect(
    page.getByRole("status").filter({ hasText: "Anfrage angenommen" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Anmelden", exact: true })
    .first()
    .click();
  await page.getByLabel("E-Mail oder Benutzername").fill("browser_fixture");
  await page
    .getByLabel("Passwort", { exact: true })
    .fill("Synthetic-Browser-Password-2026");
  await page
    .getByRole("button", { name: "Anmelden", exact: true })
    .last()
    .click();
  await expect(
    page.getByText("Konto: browser_fixture", { exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByText("Konto: browser_fixture", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Session erneuern", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Session erneuern", exact: true }),
  ).toBeEnabled();
  await page
    .getByRole("button", { name: "Alle Sessions abmelden", exact: true })
    .click();
  await expect(
    page.getByText("Konto · Anmelden oder registrieren", { exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole("checkbox", {
      name: /Germany.*Harmonised index of consumer prices.*prc_hicp_minr/,
    }),
  ).toBeVisible();
  await expect(
    page.getByText("Konto: browser_fixture", { exact: true }),
  ).toHaveCount(0);
});
