import { test, expect } from "@playwright/test";
test.use({ trace: "off", screenshot: "off", video: "off" });
test("retained official Eurostat population and fertility show source values and noncausal scatter on desktop/mobile", async ({
  page,
}, info) => {
  await page.goto("/explorer");
  await page
    .getByRole("combobox", { name: "Region", exact: true })
    .selectOption({ label: "Spain (ES)" });
  await page.getByRole("checkbox", { name: /Population on 1 January/ }).check();
  await page.getByRole("checkbox", { name: /Total fertility rate/ }).check();
  await page.getByLabel("Arbeitsweise").selectOption("analysis");
  const controls = page.getByRole("region", {
    name: "Fachübergreifende Analyse",
  });
  await controls.getByLabel("Analyse von", { exact: true }).fill("2021-01-01");
  await controls.getByLabel("Analyse bis (exklusive)").fill("2025-01-01");
  await controls.getByLabel("Zielfrequenz").selectOption("annual");
  await controls
    .getByRole("button", { name: "Analyse berechnen", exact: true })
    .click();
  const result = page.getByRole("region", {
    name: "Fachübergreifendes Ergebnis",
  });
  await expect(result).toBeVisible();
  await expect(result).toContainText("N = 4");
  await expect(result).toContainText("Korrelation ist keine Kausalität");
  await expect(result).toContainText("48619695.0000000000");
  await expect(result).toContainText("1.1000000000");
  await expect(result).toContainText("Eurostat");
  await expect(result.locator(".chart svg")).toBeVisible();
  // Screenshot includes official titles/source warning; never capture account or share credentials.
  await result.screenshot({
    path: info.outputPath("official-retained-population-fertility.png"),
    scale: "css",
  });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(page.viewportSize()!.width + 1);
});
