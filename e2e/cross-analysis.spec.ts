import { test, expect } from "@playwright/test";
test.use({ trace: "off", screenshot: "off", video: "off" });
test("synthetic cross-domain scatter, lag, dual axes, normalized overlay and explicit frequency rules on desktop/mobile", async ({
  page,
}, info) => {
  await page.goto("/explorer");
  await page.getByRole("checkbox", { name: /Synthetic births/ }).check();
  await page.getByRole("checkbox", { name: /Synthetic theft/ }).check();
  await page.getByLabel("Arbeitsweise").selectOption("analysis");
  const controls = page.getByRole("region", {
    name: "Fachübergreifende Analyse",
  });
  await controls.getByLabel("Analyse von", { exact: true }).fill("2021-01-01");
  await controls.getByLabel("Analyse bis (exklusive)").fill("2025-01-01");
  await controls
    .getByRole("button", { name: "Analyse berechnen", exact: true })
    .click();
  const result = page.getByRole("region", {
    name: "Fachübergreifendes Ergebnis",
  });
  await expect(result).toBeVisible();
  await expect(result).toContainText("N = 47");
  await expect(result).toContainText("fehlende Paare: 1 / 48");
  await expect(result.locator(".chart svg")).toBeVisible();
  await controls.getByLabel("Zeitversatz Y (Zielperioden)").fill("1");
  await expect(result).toHaveCount(0);
  await controls
    .getByRole("button", { name: "Analyse berechnen", exact: true })
    .click();
  await expect(result).toContainText("N = 46");
  await expect(
    result.getByRole("table", {
      name: "Vollständige X/Y-Paare mit Zeitversatz",
    }),
  ).toContainText("2021-02-01");
  await result.locator(".chart").scrollIntoViewIfNeeded();
  await expect(result.locator(".chart svg")).toBeInViewport({ ratio: 0.95 });
  await result.locator(".chart").screenshot({
    path: info.outputPath("cross-analysis-scatter.png"),
    scale: "css",
  });
  await controls.getByLabel("Analyseansicht").selectOption("dual-axis");
  await controls.getByLabel("Zeitversatz Y (Zielperioden)").fill("0");
  await controls
    .getByRole("button", { name: "Analyse berechnen", exact: true })
    .click();
  await expect(result).toContainText("Doppelachsen haben unabhängige Skalen");
  await expect(result.locator(".chart svg")).toContainText("Links:");
  await expect(result.locator(".chart svg")).toContainText("Rechts:");
  await result.locator(".chart").scrollIntoViewIfNeeded();
  await expect(result.locator(".chart svg")).toBeInViewport({ ratio: 0.95 });
  await result.locator(".chart").screenshot({
    path: info.outputPath("cross-analysis-dual-axis.png"),
    scale: "css",
  });
  await controls.getByLabel("Analyseansicht").selectOption("overlay");
  await controls
    .getByRole("button", { name: "Analyse berechnen", exact: true })
    .click();
  await expect(controls.getByRole("alert")).toContainText("Gemeinsame Achsen");
  await controls.getByLabel("Normalisierung").selectOption("index");
  await controls
    .getByRole("button", { name: "Analyse berechnen", exact: true })
    .click();
  await expect(result).toContainText("2021-01-01=100");
  await expect(result.getByRole("table").first()).toContainText(
    "100.0000000000",
  );
  await controls.getByLabel("Normalisierung").selectOption("none");
  await controls.getByLabel("Analyseansicht").selectOption("scatter");
  await controls.getByLabel("Zeitabgleich").selectOption("aggregate");
  await controls.getByLabel("Zielfrequenz").selectOption("annual");
  await controls.getByLabel("Aggregation Reihe 1").selectOption("sum");
  await controls.getByLabel("Aggregation Reihe 2").selectOption("sum");
  await controls
    .getByRole("button", { name: "Analyse berechnen", exact: true })
    .click();
  await expect(result).toContainText("4 Perioden");
  await expect(result.getByRole("table").first()).toContainText(
    "1332.0000000000",
  );
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(page.viewportSize()!.width + 1);
});

test("owned formula version participates in a saved cross-domain dashboard and survives reload with frozen settings", async ({
  page,
}, info) => {
  test.setTimeout(90000);
  await page.goto("/explorer");
  await page
    .getByText("Konto · Anmelden oder registrieren", { exact: true })
    .click();
  await page.getByLabel("E-Mail oder Benutzername").fill("analysis_fixture");
  await page
    .getByLabel("Passwort", { exact: true })
    .fill("Synthetic-Browser-Password-2026");
  await page
    .getByRole("button", { name: "Anmelden", exact: true })
    .last()
    .click();
  const formulas = page.getByRole("region", { name: "Meine Formeln" }),
    dashboards = page.getByRole("region", { name: "Meine Dashboards" });
  await expect(formulas).toBeVisible();
  await page.getByLabel("Von (inklusive)").fill("2021-01-01");
  await page.getByLabel("Bis (exklusive)").fill("2025-01-01");
  const formulaName = `Synthetic ${info.project.name} spending per person`;
  await formulas.getByLabel("Formelname").fill(formulaName);
  await formulas
    .getByRole("button", { name: "Variable hinzufügen", exact: true })
    .click();
  await formulas
    .getByRole("button", { name: "Variable hinzufügen", exact: true })
    .click();
  const spending = await formulas
    .getByLabel("Eingabe x")
    .locator("option")
    .filter({ hasText: "Synthetic public spending" })
    .getAttribute("value");
  const population = await formulas
    .getByLabel("Eingabe y")
    .locator("option")
    .filter({ hasText: "Synthetic population average" })
    .getAttribute("value");
  await formulas.getByLabel("Eingabe x").selectOption(spending!);
  await formulas.getByLabel("Eingabe y").selectOption(population!);
  await formulas
    .getByRole("combobox", { name: "Operation Ebene 1", exact: true })
    .selectOption("per_capita");
  await formulas
    .getByRole("button", { name: "Formel erstellen", exact: true })
    .click();
  await expect(formulas.getByRole("alert")).toHaveText(
    "Formelversion gespeichert.",
  );
  await page.getByRole("checkbox", { name: /Synthetic theft/ }).check();
  await page.getByLabel("Arbeitsweise").selectOption("analysis");
  const controls = page.getByRole("region", {
    name: "Fachübergreifende Analyse",
  });
  await controls
    .getByLabel("Eigene Formelversion")
    .selectOption({ label: formulaName + " · Version 1" });
  await controls
    .getByRole("button", { name: "Formelversion hinzufügen", exact: true })
    .click();
  await controls
    .getByRole("button", { name: "Analyse berechnen", exact: true })
    .click();
  const result = page.getByRole("region", {
    name: "Fachübergreifendes Ergebnis",
  });
  await expect(result).toContainText("EUR/person (nominal)");
  await expect(result).toContainText("100.0000000000");
  const name = `Synthetic ${info.project.name} cross dashboard`;
  await dashboards.getByLabel("Neues Dashboard").fill(name);
  await dashboards
    .getByRole("button", { name: "Dashboard erstellen", exact: true })
    .click();
  await dashboards
    .getByRole("button", {
      name: "Analyse zum Dashboard hinzufügen",
      exact: true,
    })
    .click();
  await dashboards
    .getByRole("button", { name: "Dashboard speichern", exact: true })
    .click();
  await expect(
    dashboards.getByRole("region", { name: "Fachübergreifendes Ergebnis" }),
  ).toContainText("EUR/person (nominal)");
  await page.reload();
  const saved = page.getByRole("region", { name: "Meine Dashboards" });
  await saved
    .getByRole("button", { name: new RegExp(name + " · Revision") })
    .click();
  await expect(
    saved.getByRole("region", { name: "Fachübergreifendes Ergebnis" }),
  ).toContainText("100.0000000000");
  await expect(
    saved.getByRole("region", { name: "Fachübergreifendes Ergebnis" }),
  ).toContainText("exact / monthly");
  await saved
    .getByRole("button", {
      name: "Vergleich Diagramm 1 bearbeiten",
      exact: true,
    })
    .click();
  await expect(page.getByLabel("Arbeitsweise")).toHaveValue("analysis");
  await expect(
    page
      .getByRole("region", { name: "Fachübergreifende Analyse" })
      .getByLabel("Analyse von", { exact: true }),
  ).toHaveValue("2021-01-01");
});
