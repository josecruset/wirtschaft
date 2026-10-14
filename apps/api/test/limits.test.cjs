const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { publicLimits, PUBLIC_CAPACITY } = require("../dist/statistics/limits");

function request(limiter, path = "/api/v1/series") {
  const response = new EventEmitter();
  response.headers = {};
  response.setHeader = (name, value) => (response.headers[name] = value);
  response.status = (value) => {
    response.statusCode = value;
    return response;
  };
  response.type = (value) => {
    response.contentType = value;
    return response;
  };
  response.json = (value) => (response.body = value);
  limiter({ path }, response, () => (response.admitted = true));
  return response;
}

test("global request budget resets after one monotonic minute, with bounded Retry-After", () => {
  let time = 0;
  const limiter = publicLimits(2, () => time);
  for (let i = 0; i < 2; i++) request(limiter).emit("finish");
  assert.equal(request(limiter).statusCode, 429);
  assert.equal(request(limiter).headers["Retry-After"], "60");
  time = 59999;
  assert.equal(request(limiter).headers["Retry-After"], "1");
  // Health/documentation do not consume capacity, even while throttled.
  assert.equal(request(limiter, "/api/v1/health").admitted, true);
  assert.equal(request(limiter, "/api/v1/openapi.json").admitted, true);
  time = 60000;
  assert.equal(request(limiter).admitted, true);
});

test("concurrency load shedding stays independent of window expiry and releases once on finish/abort", () => {
  let time = 0;
  const limiter = publicLimits(100, () => time);
  const pending = Array.from(
    { length: PUBLIC_CAPACITY.concurrentRequests },
    () => request(limiter),
  );
  assert.ok(pending.every((r) => r.admitted));
  const blocked = request(limiter);
  assert.equal(blocked.statusCode, 429);
  assert.equal(blocked.headers["Retry-After"], "1");
  time = 60000;
  assert.equal(request(limiter).statusCode, 429);
  pending[0].emit("close"); // Aborted request releases its slot.
  pending[0].emit("finish"); // A second event must not release another slot.
  const replacement = request(limiter);
  assert.equal(replacement.admitted, true);
  assert.equal(request(limiter).statusCode, 429);
  pending[1].emit("finish");
  pending[1].emit("close");
  assert.equal(request(limiter).admitted, true);
  assert.equal(request(limiter).statusCode, 429);
});
