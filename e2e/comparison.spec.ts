import { test, expect } from "@playwright/test";
test("anonymous published DE/ES journey: filters, line/table, provenance, compatible reindex and missing baseline rejection", async ({
  page,
}, info) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    "Wirtschafts- und Sozialdaten",
  );
  await page
    .getByRole("combobox", { name: "Kennzahl", exact: true })
    .selectOption({ label: "Harmonised index of consumer prices — total" });
  await page
    .getByRole("combobox", { name: "Region", exact: true })
    .selectOption({ label: "Germany (DE)" });
  const de = page.getByRole("checkbox", {
    name: /Germany.*Harmonised index of consumer prices.*prc_hicp_minr/,
  });
  await expect(de).toBeVisible();
  await de.focus();
  await page.keyboard.press("Space");
  await page
    .getByRole("combobox", { name: "Region", exact: true })
    .selectOption({ label: "Spain (ES)" });
  const es = page.getByRole("checkbox", {
    name: /Spain.*Harmonised index of consumer prices.*prc_hicp_minr/,
  });
  await expect(es).toBeVisible();
  await es.check();
  await page.getByLabel("Von (inklusive)").fill("2024-01-01");
  await page.getByLabel("Bis (exklusive)").fill("2024-06-01");
  await page.getByRole("button", { name: "Vergleich anzeigen" }).click();
  await expect(page.getByRole("table")).toBeVisible();
  await expect(
    page.getByRole("table").getByText("110.0000000000", { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("table").getByText(/suppressed/)).toBeVisible();
  await expect(page.locator(".comparison-result .chart svg")).toBeVisible();
  const correlation = page.getByRole("region", {
    name: "Korrelation kompatibler Reihen",
  });
  await correlation
    .getByRole("button", { name: "Korrelation berechnen", exact: true })
    .click();
  await expect(correlation.getByText(/Pearson:/)).toBeVisible();
  await expect(
    correlation.getByText(/Korrelation ist keine Kausalität/),
  ).toBeVisible();
  await expect(
    page.getByText(/HICP index level, not annual inflation/).first(),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: /^Lizenz:/ }).first(),
  ).toBeVisible();
  await expect(
    page.getByText(/Public synthetic DE\/ES fixture/).first(),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  if (info.project.name === "mobile")
    await page.locator(".comparison-result").scrollIntoViewIfNeeded();
  await page.screenshot({
    path: `test-results/comparison-${info.project.name}.png`,
    fullPage: info.project.name === "desktop",
  });
  await page
    .locator(".comparison-result .chart")
    .hover({ position: { x: 75, y: 120 } });
  await expect(page.locator(".comparison-result .chart")).toContainText(
    "Germany: 100.0000000000",
  );
  await page
    .getByRole("combobox", { name: "Darstellung", exact: true })
    .selectOption("index");
  await page.getByRole("button", { name: "Vergleich anzeigen" }).click();
  await expect(
    page.getByRole("heading", { name: /Gemeinsame Indexbasis/ }),
  ).toBeVisible();
  await expect(
    page.getByRole("table").getByText("100.0000000000", { exact: true }),
  ).toHaveCount(2);
  await expect(page.getByText(/Basiswert: 110/)).toBeVisible();
  await page.getByLabel("Basisperiodenbeginn").fill("2024-02-01");
  await page.getByRole("button", { name: "Vergleich anzeigen" }).click();
  await expect(page.getByRole("alert")).toContainText("positiver Indexwert");
  await expect(page.getByRole("table")).toHaveCount(0);
  await page.getByRole("button", { name: "Reihe 1 entfernen" }).click();
  await expect(
    page.getByRole("button", { name: "Vergleich anzeigen" }),
  ).toBeDisabled();
  expect(errors).toEqual([]);
});
