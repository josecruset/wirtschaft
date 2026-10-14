const { test } = require("node:test");
const assert = require("node:assert/strict");
const { configuration, version } = require("../dist/dashboards/model.js");
const { dashboardLimits } = require("../dist/dashboards/limits.js");
const series = [1, 2].map((n) => ({
  seriesId: `00000000-0000-4000-8000-00000000010${n}`,
}));
const valid = {
  title: "Safe dashboard",
  description: "",
  charts: [
    {
      id: "00000000-0000-4000-8000-000000000201",
      title: "Safe tile",
      chartType: "line",
      layout: { x: 0, y: 0, w: 12, h: 4 },
      request: { series, from: "2024-01-01", to: "2024-06-01", mode: "level" },
    },
  ],
};
test("strict bounded configuration and concurrency ETags reject untrusted ownership, AST, duplicate IDs and layouts", () => {
  assert.equal(configuration(valid).charts.length, 1);
  assert.equal(version('"7"'), 7);
  for (const header of [null, "7", "*", 'W/"7"', '"0"', '"2147483647"'])
    assert.throws(() => version(header));
  for (const raw of [
    { ...valid, ownerUserId: "other" },
    { ...valid, charts: [...valid.charts, ...valid.charts] },
    {
      ...valid,
      charts: [{ ...valid.charts[0], layout: { x: 11, y: 0, w: 12, h: 4 } }],
    },
    { ...valid, charts: [{ ...valid.charts[0], formulaVersionId: "private" }] },
    { ...valid, title: "a".repeat(121) },
    { ...valid, title: "bad\u0000" },
    {
      ...valid,
      charts: [
        {
          ...valid.charts[0],
          request: {
            ...valid.charts[0].request,
            ast: { eval: "process.exit()" },
          },
        },
      ],
    },
  ])
    assert.throws(() => configuration(raw));
});
test("dashboard budget rollover, concurrency and spoofed identity cannot consume public/auth budget", () => {
  let now = 0,
    allowed = 0;
  const gate = dashboardLimits(2, () => now);
  const pending = [];
  let status = 0;
  const res = () => ({
    setHeader() {},
    status(n) {
      status = n;
      return {
        type() {
          return { json() {} };
        },
      };
    },
    once(event, cb) {
      if (event === "finish") pending.push(cb);
    },
  });
  const request = (path, method = "GET") =>
    gate(
      { path, method, headers: { "x-forwarded-for": "fake" } },
      res(),
      () => allowed++,
    );
  request("/api/v1/dashboards");
  request("/api/v1/dashboards");
  request("/api/v1/dashboards");
  assert.equal(status, 429);
  pending.splice(0).forEach((cb) => cb());
  request("/api/v1/series");
  request("/api/v1/auth/login", "POST");
  assert.equal(allowed, 4);
  request("/api/v1/dashboards", "POST");
  pending.splice(0).forEach((cb) => cb());
  request("/api/v1/shares/resolve", "POST");
  pending.splice(0).forEach((cb) => cb());
  assert.equal(allowed, 6);
  now = 60001;
  request("/api/v1/dashboards");
  assert.equal(allowed, 7);
});
