const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { FAMILIES } = require("../dist/import/families.js");
const { digest } = require("../dist/import/source.js");
// CommonJS test path, independent of package runner working directory.
/* global __dirname */
const root = path.resolve(__dirname, "../../..", "docs/sources");
const inventory = JSON.parse(
  fs.readFileSync(path.join(root, "retrieval-inventory.json"), "utf8"),
);
for (const family of Object.keys(FAMILIES))
  test(`retained official ${family} snapshots match exact reviewed dimensions and checksums`, () => {
    const adapter = FAMILIES[family];
    for (const geo of adapter.regions) {
      const rec = inventory.records.find(
        (r) => r.family === family && r.geo === geo,
      );
      assert.ok(rec);
      const raw = fs.readFileSync(path.join(root, rec.fixture), "utf8");
      assert.equal(digest(raw), rec.sha256);
      const periods = adapter.range(
        adapter.annual ? "2021" : "2024-01",
        adapter.annual ? "2024" : "2024-12",
      );
      const parsed = adapter.parse(raw, geo, periods);
      assert.equal(parsed.rows.length, periods.length);
      assert.ok(parsed.rows.every((r) => r.value !== null));
      assert.equal(
        parsed.updated,
        family === "us-unemployment"
          ? null
          : new Date(rec.sourceUpdatedAt).toISOString(),
      );
    }
  });
test("annual bounds and actual source values; unavailable geography/age cannot manufacture empty series", () => {
  const a = FAMILIES.fertility,
    raw = fs.readFileSync(
      path.join(root, "fixtures/fertility-ES.json"),
      "utf8",
    );
  assert.throws(() => a.parse(raw, "ES", ["2024"]), /invalid_time_dimension/);
  for (const [f, t] of [
    ["1995", "1996"],
    ["2020-01", "2021"],
    ["2000", "2010"],
    ["2099", "2099"],
  ])
    assert.throws(() => a.range(f, t));
  const empty = fs.readFileSync(
    path.join(root, "fixtures/unemployment-EA20.json"),
    "utf8",
  );
  assert.throws(
    () =>
      FAMILIES.unemployment.parse(
        empty,
        "EA20",
        FAMILIES.unemployment.range("2024-01", "2024-12"),
      ),
    /dimension_mismatch/,
  );
});

test("source schema drift, wrong geographic method, missing, suppression, zero and unknown flags fail safely", () => {
  const a = FAMILIES.fertility,
    fixture = () =>
      JSON.parse(
        fs.readFileSync(path.join(root, "fixtures/fertility-DE.json"), "utf8"),
      ),
    periods = a.range("2021", "2024");
  for (const mutate of [
    (d) => d.id.reverse(),
    (d) => (d.dimension.indic_de.category.index = { OTHER: 0 }),
    (d) => (d.value[0] = -1),
    (d) => (d.value[0] = 21),
    (d) => (d.status = { 0: "f" }),
  ]) {
    const d = fixture();
    mutate(d);
    assert.throws(() => a.parse(JSON.stringify(d), "DE", periods));
  }
  assert.throws(
    () => a.parse(JSON.stringify(fixture()), "ES", periods),
    /dimension_mismatch/,
  );
  const d = fixture();
  d.value = { 0: 0, 1: null };
  d.status = { 1: "C" };
  const rows = a.parse(JSON.stringify(d), "DE", periods).rows;
  assert.equal(rows[0].value, "0");
  assert.equal(rows[1].status, "suppressed");
  assert.equal(rows[2].status, "missing");
  const b = FAMILIES["us-unemployment"],
    us = () =>
      JSON.parse(
        fs.readFileSync(path.join(root, "fixtures/bls-US.json"), "utf8"),
      ),
    m = b.range("2024-01", "2024-12");
  for (const mutate of [
    (d) => (d.status = "REQUEST_FAILED"),
    (d) => (d.message = ["invalid request"]),
    (d) => (d.Results.series[0].seriesID = "OTHER"),
    (d) => d.Results.series[0].data.push(d.Results.series[0].data[0]),
    (d) =>
      (d.Results.series[0].data[0].footnotes = [
        { code: "X", text: "new methodology" },
      ]),
  ]) {
    const d = us();
    mutate(d);
    assert.throws(() => b.parse(JSON.stringify(d), "US", m));
  }
  const u = us();
  u.Results.series[0].data[0].value = null;
  assert.equal(
    b.parse(JSON.stringify(u), "US", m).rows.at(-1).status,
    "missing",
  );
});

test("BLS bounded calendar years and unknown families cannot expand source requests", async () => {
  const b = FAMILIES["us-unemployment"];
  assert.equal(b.range("2023-12", "2024-01").length, 2);
  assert.throws(() => b.range("2023-02", "2026-01"), /range_limit/);
  assert.throws(() => b.url("US", "2023-12", "2024-01"), /invalid_range/);
  assert.equal(
    b.url("US", "2024-01", "2024-12"),
    "https://api.bls.gov/publicAPI/v2/timeseries/data/LNS14000000?startyear=2024&endyear=2024",
  );
  const { importOfficial } = require("../dist/import/importer.js");
  for (const family of ["constructor", "__proto__", "not-reviewed"])
    await assert.rejects(importOfficial({}, family, {}), /unknown_family/);
  const population = JSON.parse(
    fs.readFileSync(path.join(root, "fixtures/population-DE.json"), "utf8"),
  );
  population.value[0] = 1.5;
  assert.throws(
    () =>
      FAMILIES.population.parse(JSON.stringify(population), "DE", [
        "2021",
        "2022",
        "2023",
        "2024",
      ]),
    /invalid_value/,
  );
  const raw = fs.readFileSync(path.join(root, "fixtures/bls-US.json"), "utf8"),
    data = JSON.parse(raw);
  data.Results.series[0].data[0].value = "04.1000";
  const periods = b.range("2024-01", "2024-12");
  assert.deepEqual(
    b.parse(JSON.stringify(data), "US", periods).rows,
    b.parse(raw, "US", periods).rows,
  );
});

test("BLS shutdown footnote 9 preserves the sole October 2025 gap and rejects contradictory or changed notes", () => {
  const adapter = FAMILIES["us-unemployment"];
  const make = () => ({
    status: "REQUEST_SUCCEEDED",
    message: [],
    Results: {
      series: [
        {
          seriesID: "LNS14000000",
          data: [
            {
              year: "2025",
              period: "M10",
              periodName: "October",
              value: "-",
              footnotes: [
                {
                  code: "9",
                  text: "Data unavailable due to the 2025 lapse in appropriations.",
                },
              ],
            },
          ],
        },
      ],
    },
  });
  const parse = (d) => adapter.parse(JSON.stringify(d), "US", ["2025-10"]);
  const row = parse(make()).rows[0];
  assert.equal(row.value, null);
  assert.equal(row.status, "missing");
  assert.equal(row.flags, "9");
  assert.match(row.reason, /lapse in appropriations/);
  for (const mutate of [
    (r) => (r.value = "4.0"),
    (r) => (r.period = "M09"),
    (r) => (r.footnotes[0].text = "changed"),
    (r) => r.footnotes.push({ code: "P", text: "Preliminary." }),
    (r) => r.footnotes.push({ ...r.footnotes[0] }),
  ]) {
    const d = make();
    mutate(d.Results.series[0].data[0]);
    assert.throws(() => parse(d));
  }
});

test("BLS population-control footnote 12 retains the January 2026 value and is not provisional", () => {
  const a = FAMILIES["us-unemployment"];
  const d = {
    status: "REQUEST_SUCCEEDED",
    message: [],
    Results: {
      series: [
        {
          seriesID: "LNS14000000",
          data: [
            {
              year: "2026",
              period: "M01",
              value: "4.3",
              footnotes: [
                {
                  code: "12",
                  text: "January 2026 estimates were revised to incorporate updated population controls. For more information, see www.bls.gov/cps/documentation.htm#pop.",
                },
              ],
            },
          ],
        },
      ],
    },
  };
  const parse = () => a.parse(JSON.stringify(d), "US", ["2026-01"]).rows[0];
  assert.equal(parse().value, "4.3");
  assert.equal(parse().flags, "12");
  assert.equal(parse().status, "final");
  assert.match(parse().reason, /population controls/);
  d.Results.series[0].data[0].value = "-";
  assert.throws(parse);
  d.Results.series[0].data[0].value = "4.3";
  d.Results.series[0].data[0].period = "M02";
  assert.throws(parse);
});
