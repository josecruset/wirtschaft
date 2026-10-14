// Reproducible synthetic CPU/serialization benchmark, not a production SLA/load test.
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";
import { cpus } from "node:os";
const require = createRequire(import.meta.url);
const { evaluateFormula } = require("../apps/api/dist/formulas/model");
const { captureFormula } = require("../apps/api/dist/formulas/manifest");
const { exportRows, csv, xlsx } = require("../apps/api/dist/formulas/export");
const id = "00000000-0000-4000-8000-000000000001",
  vid = "00000000-0000-4000-8000-000000000010",
  fid = "00000000-0000-4000-8000-000000000020";
const day = (i) =>
    new Date(Date.UTC(2020, 0, 1 + i)).toISOString().slice(0, 10),
  stamp = "2026-01-01T00:00:00.000000Z";
function input(periods) {
  return {
    series: {
      id,
      indicatorId: id,
      regionId: id,
      datasetId: id,
      externalSeriesCode: "synthetic",
      frequency: "daily",
      unit: "index",
      baseYear: 2020,
      seasonalAdjustment: "unadjusted",
      methodology: "synthetic",
      timeZone: "UTC",
      weekStartsOn: 1,
      firstAvailable: day(0),
      lastAvailable: day(periods - 1),
      indicator: {
        id,
        code: "synthetic",
        name: "Synthetic benchmark",
        category: "synthetic",
        definition: "Not official observations",
        unit: "index",
      },
      region: { id, code: "XX", name: "Synthetic", kind: "country" },
      dataset: {
        id,
        sourceId: id,
        externalCode: "synthetic",
        title: "Synthetic",
        description: "Synthetic benchmark only",
        sourceUrl: "https://example.invalid",
        methodologyUrl: null,
        lastImportedAt: stamp,
        licenseUrl: "https://example.invalid/license",
        source: {
          id,
          name: "Synthetic",
          url: "https://example.invalid",
          license: "Synthetic only",
          licenseUrl: "https://example.invalid/license",
        },
        attribution: "Synthetic benchmark only",
      },
      warnings: [],
    },
    observations: Array.from({ length: periods }, (_, i) => ({
      id: String(i + 1),
      periodStart: day(i),
      periodEnd: day(i + 1),
      value: "100.1234567890",
      status: "final",
      statusReason: null,
      revisionNo: 1,
      sourceVintage: "benchmark",
      publishedAt: null,
      importedAt: stamp,
      sourceUpdatedAt: null,
      retrievedAt: null,
      sourceFlags: null,
      payloadSha256: null,
      sourceUrl: null,
      attribution: null,
    })),
  };
}
const scalar = () => ({ op: "decimal", value: "1" }),
  leaf = { op: "input", name: "x" };
const tree = (depth) =>
  depth
    ? { op: "multiply", left: tree(depth - 1), right: tree(depth - 1) }
    : scalar();
const full = tree(5);
full.left.left.left.left.left = leaf;
function profile(label, periods, ast) {
  const source = input(periods),
    versions = [
      {
        id: vid,
        formulaId: fid,
        versionNo: 1,
        name: label,
        spec: { formatVersion: 1, ast, bindings: { x: { seriesId: id } } },
      },
    ],
    request = {
      kind: "formula",
      formulaVersionId: vid,
      from: day(0),
      to: day(periods),
    },
    times = [];
  for (let i = 0; i < 25; i++) {
    const start = performance.now();
    evaluateFormula(vid, versions, [source], {}, request, stamp);
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  const start = performance.now(),
    m = captureFormula(request, versions, {}, [source], request, stamp),
    captureMs = performance.now() - start;
  const rows = exportRows(JSON.parse(m.canonicalResult), m.text, 0, 24),
    exports = {};
  for (const [name, fn] of Object.entries({ csv, xlsx })) {
    const begin = performance.now();
    try {
      const b = fn(rows);
      exports[name] = {
        bytes: b.length,
        ms: +(performance.now() - begin).toFixed(2),
      };
    } catch (e) {
      if (e.status !== 413) throw e;
      exports[name] = {
        status: 413,
        ms: +(performance.now() - begin).toFixed(2),
      };
    }
  }
  return {
    label,
    periods,
    iterations: 25,
    medianMs: +times[12].toFixed(2),
    p95Ms: +times[23].toFixed(2),
    serialPerSecond: +(25000 / times.reduce((a, b) => a + b, 0)).toFixed(2),
    captureMs: +captureMs.toFixed(2),
    manifestBytes: Buffer.byteLength(m.text),
    exports,
  };
}
console.log(
  JSON.stringify(
    {
      node: process.version,
      cpu: cpus()[0]?.model,
      profiles: [
        profile("Typical 120 periods", 120, {
          op: "multiply",
          left: leaf,
          right: scalar(),
        }),
        profile("Maximum 2000 periods / 63 nodes", 2000, full),
      ],
    },
    null,
    2,
  ),
);
