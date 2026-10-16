import { test, expect } from "@playwright/test";
// No cookie/token-bearing traces, videos or automatic failure screenshots.
test.use({ trace: "off", screenshot: "off", video: "off" });
// Clear bearer/password fields before any failure context can be collected.
test.afterEach(async ({ page }) => {
  await page
    .locator("input[type=password]")
    .evaluateAll((nodes) =>
      nodes.forEach((node) => {
        (node as HTMLInputElement).value = "";
      }),
    )
    .catch(() => {});
});
test("personal two-dashboard/two-chart journey: exact reload, edit, history, reviewed share/revoke and responsive UI", async ({
  page,
  browser,
}, info) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/explorer");
  await page
    .getByText("Konto · Anmelden oder registrieren", { exact: true })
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
    page.getByRole("heading", { name: "Meine Dashboards", exact: true }),
  ).toBeVisible();
  const dashboard = page.getByRole("region", { name: "Meine Dashboards" });
  for (const suffix of ["Primary", "Secondary"]) {
    await dashboard
      .getByLabel("Neues Dashboard")
      .fill(`${info.project.name} ${suffix}`);
    await dashboard
      .getByRole("button", { name: "Dashboard erstellen", exact: true })
      .click();
    await expect(dashboard.getByLabel("Dashboard-Titel")).toHaveValue(
      `${info.project.name} ${suffix}`,
    );
  }
  await dashboard
    .getByRole("button", {
      name: new RegExp(`${info.project.name} Primary · Revision`),
    })
    .click();
  await page
    .getByRole("checkbox", {
      name: /Germany.*Harmonised index of consumer prices.*prc_hicp_minr/,
    })
    .check();
  await page
    .getByRole("checkbox", {
      name: /Spain.*Harmonised index of consumer prices.*prc_hicp_minr/,
    })
    .check();
  await page.getByLabel("Von (inklusive)").fill("2024-01-01");
  await page.getByLabel("Bis (exklusive)").fill("2024-06-01");
  await page
    .getByRole("button", { name: "Vergleich anzeigen", exact: true })
    .click();
  await expect(page.getByRole("table").first()).toBeVisible();
  for (let i = 0; i < 2; i++)
    await dashboard
      .getByRole("button", {
        name: "Aktuellen Vergleich als Diagramm hinzufügen",
        exact: true,
      })
      .click();
  await dashboard
    .getByLabel("Diagrammtitel 1", { exact: true })
    .fill("Deutschland und Spanien");
  await dashboard
    .getByLabel("Diagrammtitel 2", { exact: true })
    .fill("Fixierte Tabelle");
  await dashboard
    .getByRole("combobox", { name: "Ansicht Diagramm 2", exact: true })
    .selectOption("table");
  await dashboard
    .getByRole("button", { name: "Dashboard speichern", exact: true })
    .click();
  await expect(dashboard.getByRole("alert")).toHaveText(
    "Dashboard gespeichert.",
  );
  await page.reload();
  await dashboard
    .getByRole("button", {
      name: new RegExp(`${info.project.name} Primary · Revision`),
    })
    .click();
  await expect(dashboard.getByRole("table")).toHaveCount(2);
  await expect(
    dashboard.getByLabel("Diagrammtitel 1", { exact: true }),
  ).toHaveValue("Deutschland und Spanien");
  await dashboard
    .getByRole("button", {
      name: "Vergleich Diagramm 1 bearbeiten",
      exact: true,
    })
    .click();
  await page.getByLabel("Bis (exklusive)", { exact: true }).fill("2024-05-01");
  await page
    .getByRole("combobox", { name: "Darstellung", exact: true })
    .selectOption("index");
  await page
    .getByRole("button", { name: "Vergleich anzeigen", exact: true })
    .click();
  await expect(
    page
      .locator("main > .comparison-result")
      .getByRole("heading", { level: 2 }),
  ).toContainText("Gemeinsame Indexbasis");
  await dashboard
    .getByRole("button", {
      name: "Geänderten Vergleich übernehmen",
      exact: true,
    })
    .click();
  await dashboard
    .getByRole("button", { name: "Dashboard speichern", exact: true })
    .click();
  await expect(dashboard.getByRole("alert")).toHaveText(
    "Dashboard gespeichert.",
  );
  await expect(
    dashboard
      .getByRole("heading", { level: 2 })
      .filter({ hasText: "Gemeinsame Indexbasis" }),
  ).toHaveCount(1);
  await dashboard
    .getByLabel("Dashboard-Titel")
    .fill(`${info.project.name} Revised`);
  await dashboard.getByLabel("Layout y Diagramm 2", { exact: true }).fill("5");
  await expect(
    dashboard.getByLabel(/Gespeicherte Revision geprüft/),
  ).toBeDisabled();
  await dashboard
    .getByRole("button", { name: "Dashboard speichern", exact: true })
    .click();
  await expect(dashboard.getByRole("alert")).toHaveText(
    "Dashboard gespeichert.",
  );
  await dashboard.getByLabel("Historische Revision").selectOption("2");
  await expect(dashboard.getByLabel("Dashboard-Titel")).toHaveValue(
    `${info.project.name} Primary`,
  );
  await expect(
    dashboard.getByRole("button", { name: "Dashboard speichern", exact: true }),
  ).toBeDisabled();
  await dashboard
    .getByRole("button", { name: "Aktuelle Version laden", exact: true })
    .click();
  await expect(dashboard.getByLabel("Dashboard-Titel")).toHaveValue(
    `${info.project.name} Revised`,
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  // Safe cropped evidence contains only synthetic chart/config values, no account panel or bearer link.
  await dashboard
    .locator(".dashboard-grid")
    .screenshot({ path: `test-results/dashboard-${info.project.name}.png` });
  await dashboard.getByLabel(/Gespeicherte Revision geprüft/).check();
  await dashboard
    .getByRole("button", { name: "Freigabelink erstellen", exact: true })
    .click();
  const link = await dashboard
    .getByLabel("Neuer Freigabelink (nur jetzt sichtbar)")
    .inputValue();
  await dashboard
    .getByRole("button", { name: "Link ausblenden", exact: true })
    .click();
  const context = await browser.newContext({
    viewport:
      info.project.name === "mobile"
        ? { width: 393, height: 851 }
        : { width: 1440, height: 900 },
  });
  try {
    const shared = await context.newPage();
    await shared.goto("/explorer");
    await shared.evaluate((fragment) => {
      window.location.hash = fragment;
    }, new URL(link).hash);
    await expect(
      shared
        .getByRole("region", { name: "Freigegebenes Dashboard" })
        .getByRole("table"),
    ).toHaveCount(2);
    expect(await shared.evaluate(() => window.location.hash)).toBe("");
    await expect(
      shared.getByText("Konto: browser_fixture", { exact: true }),
    ).toHaveCount(0);
    const revoked = page.waitForResponse(
      (r) =>
        r.request().method() === "DELETE" &&
        /\/dashboards\/[^/]+\/shares\/[^/]+$/.test(new URL(r.url()).pathname),
    );
    await dashboard
      .getByRole("button", { name: "Freigabe widerrufen", exact: true })
      .last()
      .click();
    expect((await revoked).status()).toBe(200);
    await expect(
      dashboard.getByRole("button", {
        name: "Freigabe widerrufen",
        exact: true,
      }),
    ).toHaveCount(0);
    await shared.evaluate((fragment) => {
      window.location.hash = fragment;
    }, new URL(link).hash);
    await expect(
      shared
        .getByRole("region", { name: "Freigegebenes Dashboard" })
        .getByRole("alert"),
    ).toHaveText("Diese Freigabe ist nicht verfügbar oder wurde widerrufen.");
  } finally {
    await context.close();
  }
  await dashboard
    .getByRole("button", {
      name: "Dashboard löschen und Freigaben widerrufen",
      exact: true,
    })
    .click();
  await expect(dashboard.getByRole("alert")).toContainText(
    "Dashboard gelöscht",
  );
  expect(errors).toEqual([]);
});
