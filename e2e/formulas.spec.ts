import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
test.use({ trace: "off", screenshot: "off", video: "off" });
test.afterEach(async ({ page }) => {
  await page
    .locator("input[type=password]")
    .evaluateAll((nodes) =>
      nodes.forEach((n) => {
        (n as HTMLInputElement).value = "";
      }),
    )
    .catch(() => {});
});
function fixture(project: string, action: "seed" | "correct" | "withdraw") {
  const compose = process.env.SMOKE_PROJECT;
  if (!compose || !/^wirtschaft-smoke-[a-zA-Z0-9_-]+$/.test(compose))
    throw new Error(
      "Isolated SMOKE_PROJECT required for formula browser fixture",
    );
  execFileSync(
    "docker",
    [
      "compose",
      "--env-file",
      ".env.compose-test",
      "-p",
      compose,
      "-f",
      "compose.yaml",
      "run",
      "--rm",
      "--no-deps",
      "-e",
      "SEED_FIXTURES=1",
      "-e",
      `FORMULA_FIXTURE_KEY=${project}`,
      "db-test",
      "node",
      "db/fixtures/formulas.mjs",
      action,
    ],
    { stdio: "pipe", timeout: 20000 },
  );
}
test("formula editor, immutable dashboard after corrections/version edits, CSV/XLSX and withdrawal", async ({
  page,
}, info) => {
  test.setTimeout(90000);
  fixture(info.project.name, "seed");
  try {
    await page.goto("/explorer");
    await page
      .getByText("Konto · Anmelden oder registrieren", { exact: true })
      .click();
    await page.getByLabel("E-Mail oder Benutzername").fill("formula_fixture");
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
    await page
      .getByRole("combobox", { name: "Kennzahl", exact: true })
      .selectOption({ label: "Synthetic formula " + info.project.name });
    await page.getByLabel("Von (inklusive)").fill("2024-01-01");
    await page.getByLabel("Bis (exklusive)").fill("2024-03-01");
    await expect(
      page.getByRole("checkbox", { name: /Synthetic formula/ }),
    ).toBeVisible();
    await formulas
      .getByLabel("Formelname")
      .fill(info.project.name + " formula");
    await formulas
      .getByRole("button", { name: "Variable hinzufügen", exact: true })
      .click();
    await formulas
      .getByRole("combobox", { name: "Operation Ebene 1", exact: true })
      .selectOption("multiply");
    await formulas.getByLabel("Dezimalzahl", { exact: true }).fill("2");
    await formulas
      .getByRole("button", { name: "Formel erstellen", exact: true })
      .click();
    await expect(formulas.getByRole("alert")).toHaveText(
      "Formelversion gespeichert.",
    );
    await formulas
      .getByRole("button", { name: "Formel berechnen", exact: true })
      .click();
    await expect(
      formulas.getByRole("table").getByText("200.2469135780", { exact: true }),
    ).toBeVisible();
    await dashboards
      .getByLabel("Neues Dashboard")
      .fill(info.project.name + " formula dashboard");
    await dashboards
      .getByRole("button", { name: "Dashboard erstellen", exact: true })
      .click();
    await expect(dashboards.getByLabel("Dashboard-Titel")).toHaveValue(
      info.project.name + " formula dashboard",
    );
    await dashboards
      .getByRole("button", {
        name: "Berechnete Formel zum Dashboard hinzufügen",
        exact: true,
      })
      .click();
    await dashboards
      .getByRole("button", { name: "Dashboard speichern", exact: true })
      .click();
    await expect(dashboards.getByRole("alert")).toHaveText(
      "Dashboard gespeichert.",
    );
    const table = dashboards.getByRole("table");
    await expect(
      table.getByText("200.2469135780", { exact: true }),
    ).toBeVisible();
    fixture(info.project.name, "correct");
    await formulas.getByLabel("Dezimalzahl", { exact: true }).fill("3");
    await formulas
      .getByRole("button", {
        name: "Neue Formelversion speichern",
        exact: true,
      })
      .click();
    await expect(formulas.getByRole("alert")).toHaveText(
      "Formelversion gespeichert.",
    );
    await page.reload();
    await dashboards
      .getByRole("button", {
        name: new RegExp(info.project.name + " formula dashboard · Revision"),
      })
      .click();
    await expect(
      table.getByText("200.2469135780", { exact: true }),
    ).toBeVisible();
    await expect(
      table.getByText("999.3703703670", { exact: true }),
    ).toHaveCount(0);
    for (const format of ["CSV", "XLSX"]) {
      const downloadPromise = page.waitForEvent("download");
      await dashboards
        .getByRole("button", { name: format + " exportieren", exact: true })
        .click();
      const downloaded = await downloadPromise,
        path = await downloaded.path();
      expect(await downloaded.failure()).toBeNull();
      const bytes = await readFile(path!);
      if (format === "CSV") {
        expect(bytes.toString()).toContain("200.2469135780");
        expect(bytes.toString()).toContain("100.1234567890");
        expect(bytes.toString()).not.toContain("333.1234567890");
      } else {
        expect(bytes.readUInt32LE(0)).toBe(0x04034b50);
        expect(bytes.toString()).toContain('t="inlineStr"');
        expect(bytes.toString()).not.toContain("<f>");
        expect(bytes.toString()).toContain("200.2469135780");
      }
    }
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await dashboards
      .locator(".dashboard-grid")
      .screenshot({ path: `test-results/formulas-${info.project.name}.png` });
    fixture(info.project.name, "withdraw");
    await page.reload();
    await dashboards
      .getByRole("button", {
        name: new RegExp(info.project.name + " formula dashboard · Revision"),
      })
      .click();
    await expect(dashboards.getByRole("table")).toHaveCount(0);
    await expect(dashboards.getByText(/Keine Ersatzberechnung/)).toBeVisible();
    await expect(
      dashboards.getByRole("button", { name: "CSV exportieren", exact: true }),
    ).toHaveCount(0);
  } finally {
    fixture(info.project.name, "withdraw");
  }
});
