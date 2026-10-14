const { test } = require("node:test");
const assert = require("node:assert/strict");
const { fixture } = require("./hicp-fixture.cjs");
const {
  parsePayload,
  strictJson,
  months,
  nextMonth,
  sourceUrl,
} = require("../dist/import/source.js");
const { retrieve } = require("../dist/import/http.js");
const parse = (data) =>
  parsePayload(JSON.stringify(data), "DE", ["2024-01", "2024-02", "2024-03"]);

test("monthly index metadata, exact decimals, leap-month endpoints and bounded queries", () => {
  const data = fixture();
  data.value[0] = 95.8;
  data.value[1] = 0;
  assert.deepEqual(
    parse(data).rows.map((row) => row.value),
    ["95.8", "0", "102"],
  );
  assert.equal(nextMonth("2024-02"), "2024-03");
  assert.equal(months("2024-01", "2024-03").length, 3);
  assert.match(sourceUrl("ES", "2024-01", "2024-03"), /coicop18=TOTAL&geo=ES/);
  for (const [from, to] of [
    ["1995-01", "1996-01"],
    ["2024-13", "2024-13"],
    ["2024-02", "2024-01"],
    ["2000-01", "2010-01"],
    ["2099-01", "2099-02"],
  ])
    assert.throws(() => months(from, to));
});
test("sparse values, suppressed flags, omitted months and zero stay distinct", () => {
  const data = fixture();
  delete data.value[0];
  data.value[1] = null;
  data.status = { 1: "C" };
  const rows = parse(data).rows;
  assert.equal(rows[0].status, "missing");
  assert.equal(rows[1].status, "suppressed");
  delete data.dimension.time.category.index["2024-02"];
  data.dimension.time.category.index["2024-03"] = 1;
  data.size[4] = 2;
  data.value = { 0: 100, 1: 102 };
  data.status = {};
  assert.equal(
    parse(data).rows[1].reason,
    "Period absent from source time dimension",
  );
});
test("provisional/estimated/quality flags are retained and incompatible flags fail closed", () => {
  const data = fixture();
  data.status = { 0: "p", 1: "e", 2: "b u" };
  const rows = parse(data).rows;
  assert.deepEqual(
    rows.map((row) => row.status),
    ["provisional", "estimated", "final"],
  );
  assert.equal(rows[2].flags, "bu");
  for (const flag of ["C", "N", "P", "c", "m", "f", "?"]) {
    data.status[0] = flag;
    assert.throws(() => parse(data));
  }
  data.value[0] = null;
  data.status[0] = "p";
  assert.throws(() => parse(data));
});
test("reject malformed/ambiguous source records, incompatible dimensions and unsafe numerics", () => {
  for (const value of ["95.8", -1, 1e20, {}, true]) {
    const data = fixture();
    data.value[0] = value;
    assert.throws(() => parse(data));
  }
  const mutations = [
    (d) => (d.source = "OTHER"),
    (d) => (d.dimension.geo.category.index = { ES: 0 }),
    (d) => (d.dimension.unit.category.index = { I15: 0 }),
    (d) => (d.dimension.time.category.index["2024-02"] = 0),
    (d) => (d.dimension.time.category.index["2024-04"] = 3),
    (d) => (d.value[9] = 1),
    (d) => (d.updated = "2099-01-01T00:00:00Z"),
    (d) => (d.updated = "garbage"),
    (d) => (d.updated = "2025-02-31T00:00:00Z"),
    (d) => d.id.reverse(),
  ];
  for (const mutation of mutations) {
    const data = fixture();
    mutation(data);
    assert.throws(() => parse(data));
  }
  assert.throws(
    () => strictJson('{"value":{"0":100,"0":101}}'),
    /duplicate_source_key/,
  );
  assert.throws(
    () => strictJson('{"value":1,"\\u0076alue":2}'),
    /duplicate_source_key/,
  );
  for (const raw of [
    '{"a":1,}',
    "[1,]",
    '{"a":NaN}',
    "{} junk",
    "[".repeat(40) + "]".repeat(40),
  ])
    assert.throws(() => strictJson(raw));
  assert.throws(() => strictJson(" ".repeat(2097153)), /payload_limit/);
});
test("HTTP throttle, bounded retries, Retry-After and successful raw body", async () => {
  const delays = [],
    statuses = [];
  let attempts = 0;
  const result = await retrieve(
    "https://example.invalid",
    {
      sleep: async (ms) => {
        delays.push(ms);
      },
      fetch: async () =>
        ++attempts < 3
          ? new Response(null, { status: 429, headers: { "retry-after": "2" } })
          : new Response('{"ok":true}', {
              headers: { "content-type": "application/json" },
            }),
    },
    (s) => statuses.push(s),
  );
  assert.equal(result, '{"ok":true}');
  assert.deepEqual(statuses, [429, 429, 200]);
  assert.deepEqual(delays, [1000, 2000, 1000, 2000, 1000]);
});
test("HTTP partial/network failure, redirect/non-JSON/large body and long Retry-After fail safely", async () => {
  const cases = [
    () => new Response(null, { status: 404 }),
    () => new Response(null, { status: 202 }),
    () => new Response("html"),
    () =>
      new Response(null, { status: 503, headers: { "retry-after": "3600" } }),
    () =>
      new Response(" ".repeat(2097153), {
        headers: { "content-type": "application/json" },
      }),
    () => {
      throw new Error("secret network detail");
    },
  ];
  for (const response of cases)
    await assert.rejects(
      retrieve(
        "https://example.invalid",
        { sleep: async () => {}, fetch: async () => response() },
        () => {},
      ),
    );
  let tries = 0;
  await assert.rejects(
    retrieve(
      "https://example.invalid",
      {
        sleep: async () => {},
        fetch: async () => {
          tries++;
          return new Response(null, { status: 503 });
        },
      },
      () => {},
    ),
    /http_retry_exhausted/,
  );
  assert.equal(tries, 3);
});

test("partial HTTP body failures are sanitized and never accepted as complete JSON", async () => {
  const { ReadableStream } = require("node:stream/web");
  let pull = 0;
  const body = new ReadableStream({
    pull(controller) {
      if (++pull === 1) controller.enqueue(Buffer.from('{"incomplete":'));
      else controller.error(new Error("sensitive upstream detail"));
    },
  });
  await assert.rejects(
    retrieve(
      "https://example.invalid",
      {
        sleep: async () => {},
        fetch: async () =>
          new Response(body, {
            headers: { "content-type": "application/json" },
          }),
      },
      () => {},
    ),
    /http_body_failure/,
  );
});
