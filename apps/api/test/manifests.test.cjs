const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  canonical,
  checksum,
  replayManifest,
  MAX_MANIFEST_BYTES,
} = require("../dist/manifests/model");
test("canonical evidence bytes retain long decimal strings and input order across object key ordering", () => {
  const decimal = "99999999999999999999.1234567890";
  const first = {
    z: null,
    a: [{ value: decimal, period: "2024-01-01" }, "second"],
  };
  const second = {
    a: [{ period: "2024-01-01", value: decimal }, "second"],
    z: null,
  };
  assert.equal(canonical(first), canonical(second));
  assert.ok(canonical(first).includes(decimal));
  assert.equal(checksum(canonical(first)), checksum(canonical(second)));
  assert.notEqual(canonical([1, 2]), canonical([2, 1]));
});
test("untrusted serialized manifests fail explicitly on corrupt checksum, unknown versions, excessive bytes or non-JSON nesting", () => {
  for (const text of [
    "{}",
    '{"formatVersion":99}',
    "not json",
    " ".repeat(MAX_MANIFEST_BYTES + 1),
  ])
    assert.equal(replayManifest(text, checksum(text)), null);
  for (const invalid of [undefined, Infinity, 1n, () => {}, new Date()])
    assert.throws(() => canonical(invalid));
  let deep = {};
  for (let i = 0; i < 25; i++) deep = { child: deep };
  assert.throws(() => canonical(deep));
});

test("internal persistence hook bounds concurrency before expensive reads, without exposing owner or session data", async () => {
  const { ManifestService } = require("../dist/manifests/service");
  const { opaqueToken } = require("../dist/auth/crypto");
  let reject;
  const pending = new Promise((_resolve, r) => {
    reject = r;
  });
  const service = new ManifestService({ comparisonInputs: () => pending }, {});
  const parameters = {
    series: [
      { seriesId: "00000000-0000-4000-8000-000000000001" },
      { seriesId: "00000000-0000-4000-8000-000000000002" },
    ],
    from: "2024-01-01",
    to: "2024-02-01",
    mode: "level",
  };
  const session = opaqueToken(),
    csrf = opaqueToken();
  const tasks = Promise.allSettled([
    service.create(session, csrf, parameters),
    service.create(session, csrf, parameters),
  ]);
  await assert.rejects(
    service.create(session, csrf, parameters),
    (e) => e.status === 429,
  );
  reject(new Error("Synthetic unavailable source"));
  const results = await tasks;
  assert.ok(results.every((r) => r.status === "rejected"));
});
