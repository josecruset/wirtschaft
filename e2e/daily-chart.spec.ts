import { test, expect } from "@playwright/test";
import {
  fixtureObservations,
  fixtureComparison,
  fixtureSeries,
  indicator,
} from "../apps/web/src/test-fixtures";

test.use({ timezoneId: "America/Los_Angeles" });

test("homepage automatically shows the daily chart, keeps exact source data and rotates at midnight", async ({
  page,
}, info) => {
  const seriesCatalog = fixtureSeries.map((s) => ({
    ...s,
    firstAvailable: "2023-01-01",
    lastAvailable: "2024-12-01",
  }));
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // The browser runs in a different zone; the selected day remains shared.
  await page.clock.install({ time: new Date("2026-11-02T22:59:40Z") });
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/users/me")) {
      await route.fulfill({ status: 401, json: {} });
      return;
    }
    if (path.endsWith("/analysis/compare")) {
      await route.fulfill({ json: fixtureComparison });
      return;
    }
    if (path.endsWith("/observations")) {
      const series = seriesCatalog.find((s) => path.includes(s.id))!;
      const data = fixtureObservations(series);
      data.series = {
        ...data.series,
        dataset: {
          ...data.series.dataset,
          attribution:
            "Source: World Bank — World Development Indicators, https://data.worldbank.org/indicator/SH.XPD.CHEX.PC.CD. Original measurements; consult the linked source license and methodology.",
        },
      };
      // More periods exercise a visible trend and an explicit missing value.
      data.observations = Array.from({ length: 24 }, (_, i) => {
        const year = 2023 + Math.floor(i / 12);
        const month = String((i % 12) + 1).padStart(2, "0");
        const next = new Date(Date.UTC(year, (i % 12) + 1, 1))
          .toISOString()
          .slice(0, 10);
        return {
          ...data.observations[0]!,
          id: String(i + 1),
          periodStart: `${year}-${month}-01`,
          periodEnd: next,
          value: i === 10 ? null : `${100 + i}.1234567890`,
          status: i === 10 ? "missing" : "final",
          statusReason: i === 10 ? "Synthetic missing period" : null,
        };
      });
      await route.fulfill({ json: data });
      return;
    }
    await route.fulfill({
      json: {
        items: path.endsWith("/series")
          ? seriesCatalog
          : path.endsWith("/indicators")
            ? [indicator]
            : fixtureSeries.map((s) => s.region),
        nextCursor: null,
      },
    });
  });
  await page.goto("/");
  const daily = page.locator(".daily-chart");
  await expect(daily.locator(".chart svg")).toBeVisible();
  await expect(daily.locator("time")).toHaveAttribute("datetime", "2026-11-02");
  const title = await daily.getByRole("heading", { level: 2 }).textContent();
  await expect(
    daily.getByText("123.1234567890", { exact: false }),
  ).toBeVisible();
  await expect(
    daily.getByRole("link", { name: "Zur Datenquelle" }),
  ).toHaveAttribute("href", "https://example.invalid/source");
  await expect(daily.getByRole("table")).toHaveCount(0);
  await daily.screenshot({
    path: `test-results/daily-chart-${info.project.name}.png`,
  });
  await daily
    .getByRole("button", { name: "Originalwerte und Quellen anzeigen" })
    .click();
  await expect(
    daily.getByRole("table").getByText("123.1234567890", { exact: true }),
  ).toBeVisible();
  await expect(
    daily.getByRole("table").getByText("Synthetic missing period"),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  expect(
    await page
      .locator(".catalog-stats")
      .evaluate((e) => e.scrollWidth <= e.clientWidth),
  ).toBe(true);
  await daily
    .getByRole("button", { name: "Originalwerte und Quellen schließen" })
    .click();
  await page.clock.fastForward(31_000);
  await expect(daily.locator("time")).toHaveAttribute("datetime", "2026-11-03");
  await expect(daily.getByRole("heading", { level: 2 })).not.toHaveText(title!);
  await expect(daily.locator(".chart svg")).toBeVisible();
  // Exercise the real root routing that was absent from the first implementation.
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Die Welt in Zahlen verstehen.",
  );
  await expect(
    page
      .getByRole("navigation", { name: "Beispieldashboards" })
      .getByRole("button"),
  ).toHaveCount(6);
  await daily.getByRole("link", { name: "Eigene Reihen entdecken →" }).click();
  await expect(page).toHaveURL(/#katalog$/);
  await expect(
    page.getByRole("heading", { name: "Der Datenkatalog" }),
  ).toBeInViewport();
  await page.getByRole("link", { name: "Eigene Analyse", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Wirtschafts- und Sozialdaten entdecken.",
  );
  await expect(page.locator(".daily-chart")).toHaveCount(0);
  const checks = page.getByRole("checkbox");
  await checks.nth(0).check();
  await checks.nth(1).check();
  await page.getByLabel("Von (inklusive)").fill("2024-01-01");
  await page.getByLabel("Bis (exklusive)").fill("2024-03-01");
  await page.getByRole("button", { name: "Vergleich anzeigen" }).click();
  await expect(
    page.locator("main > .comparison-result .chart svg"),
  ).toBeVisible();
  await page
    .getByRole("link", { name: /Wirtschaft Öffentliche Statistik/ })
    .click();
  await expect(page.locator(".daily-chart .chart svg")).toBeVisible();
  expect(errors).toEqual([]);
});
