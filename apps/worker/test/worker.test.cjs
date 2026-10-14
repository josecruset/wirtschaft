const { test } = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { createWorkerServer } = require("../dist/worker");
test("idle worker readiness probes database, outage is sanitized and jobs are inaccessible", async () => {
  let fail = false;
  const server = createWorkerServer(async () => {
    if (fail) throw new Error("secret");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port;
  try {
    assert.deepEqual(await (await fetch(url + "/health")).json(), {
      status: "ok",
      mode: "idle",
    });
    fail = true;
    const response = await fetch(url + "/health");
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { status: "unavailable" });
    assert.equal((await fetch(url + "/jobs", { method: "POST" })).status, 404);
    assert.equal(
      (await fetch(url + "/health", { method: "POST" })).status,
      404,
    );
  } finally {
    server.close();
    await once(server, "close");
  }
});
