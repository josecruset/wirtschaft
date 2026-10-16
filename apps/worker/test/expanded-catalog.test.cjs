/* global __dirname */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  CATALOG,
  entry,
  bounds,
  decimalValue,
  exactJson,
  parseWorldBank,
  parseEcb,
  verifyWorldBankMetadata,
  verifyWorldBankRights,
} = require("../dist/import/expanded.js");
const fixture = (name) =>
  fs.readFileSync(
    path.join(
      __dirname,
      "../../../docs/sources/expanded-fixtures",
      name + ".json",
    ),
    "utf8",
  );
test("reviewed catalog has unique identifiers, ten themes and explicit original definitions", () => {
  assert.ok(CATALOG.length >= 50);
  assert.equal(
    new Set(CATALOG.map((a) => a.provider + ":" + a.id)).size,
    CATALOG.length,
  );
  assert.equal(new Set(CATALOG.map((a) => a.category)).size, 10);
  for (const a of CATALOG) {
    assert.ok(a.name && a.definition && a.unit && a.method && a.regions.length);
    if (a.provider === "WB") assert.match(a.metadataHash, /^[a-f0-9]{64}$/);
  }
  assert.equal(entry("WB:SL.TLF.PART.ZS").name, "Teilzeitbeschäftigungsquote");
  assert.match(entry("ESTAT:government-balance").definition, /negativ/);
  assert.throws(() => entry("__proto__"));
});
test("bounded ranges and exact numeric tokens do not silently change official precision", () => {
  assert.throws(
    () => bounds(entry("WB:NY.GDP.MKTP.KD"), "2010", "2025"),
    /range_limit/,
  );
  assert.equal(bounds(entry("WB:NY.GDP.MKTP.KD"), "2016", "2025").length, 10);
  assert.deepEqual(decimalValue("1.12345678905"), {
    value: "1.123456789",
    rounded: true,
  });
  assert.deepEqual(decimalValue("-1234567890123456789.1234567890"), {
    value: "-1234567890123456789.123456789",
    rounded: false,
  });
  assert.equal(
    exactJson('{"value":1.1234567890123456789}').value.numeric,
    "1.1234567890123456789",
  );
  assert.throws(
    () => exactJson('{"value":1,"value":2}'),
    /duplicate_source_key/,
  );
  assert.throws(() => decimalValue("1e20"));
});
test("World Bank identities, dimensions, pagination, revision metadata and missing values are strict", () => {
  const a = entry("WB:NY.GDP.MKTP.KD"),
    raw = fixture("wb-gdp-data"),
    meta = fixture("wb-gdp-metadata");
  verifyWorldBankMetadata(meta, a);
  verifyWorldBankRights(fixture("wb-gdp-rights"), a);
  const rights = JSON.parse(fixture("wb-gdp-rights"));
  rights.source[0].concept[0].variable[0].metatype.find(
    (x) => x.id === "License_Type",
  ).value = "restricted";
  assert.throws(
    () => verifyWorldBankRights(JSON.stringify(rights), a),
    /source_rights_changed/,
  );
  const p = parseWorldBank(raw, a, ["2024", "2025"]);
  assert.equal(p.rows.length, 20);
  assert.ok(p.rows.every((r) => r.value !== null));
  for (const mutate of [
    (d) => (d[0].pages = 2),
    (d) => (d[1][0].indicator.id = "UNKNOWN"),
    (d) => (d[1][0].country.id = "ZZ"),
    (d) => d[1].push(d[1][0]),
    (d) => (d[1][0].obs_status = "unreviewed"),
  ]) {
    const d = JSON.parse(raw);
    mutate(d);
    assert.throws(() => parseWorldBank(JSON.stringify(d), a, ["2024", "2025"]));
  }
  const d = JSON.parse(raw);
  d[1][0].value = null;
  const m = parseWorldBank(JSON.stringify(d), a, ["2024", "2025"]);
  assert.equal(m.rows.filter((r) => r.value === null).length, 1);
  assert.equal(m.rows.find((r) => r.value === null).status, "missing");
  const changed = JSON.parse(meta);
  changed[1][0].sourceNote += " changed";
  assert.throws(
    () => verifyWorldBankMetadata(JSON.stringify(changed), a),
    /source_metadata_changed/,
  );
});
test("ECB verifies currency, multiplier, adjustment, confidentiality and status; prepared is not publication time", () => {
  const periods = Array.from(
    { length: 12 },
    (_, i) => `2025-${String(i + 1).padStart(2, "0")}`,
  );
  for (const [id, file] of [
    ["ECB:eur-usd", "ecb-exr-data"],
    ["ECB:m3", "ecb-m3-data"],
  ]) {
    const a = entry(id),
      raw = fixture(file),
      p = parseEcb(raw, a, periods);
    assert.equal(p.rows.length, 12);
    assert.equal(p.updated, null);
    const d = JSON.parse(raw);
    d.structure.dimensions.series[0].values[0].id = "Q";
    assert.throws(
      () => parseEcb(JSON.stringify(d), a, periods),
      /dimension_mismatch/,
    );
    const bad = JSON.parse(raw),
      s = Object.values(bad.dataSets[0].series)[0];
    s.observations[0][2] = 99;
    assert.throws(() => parseEcb(JSON.stringify(bad), a, periods));
  }
});
