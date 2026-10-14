// Piped into two existing containers with distinct network addresses by smoke-compose.sh.
import assert from "node:assert/strict";
import { networkInterfaces } from "node:os";
import { performance } from "node:perf_hooks";

const mode = process.argv[2];
assert.ok(["client", "exhaust"].includes(mode));
const base = "http://web:8080/api/v1";
const document = await (await fetch(base + "/openapi.json")).json();
assert.match(document.info.description, /global capacity of 1200 requests/);
const started = performance.now();
async function get(path, headers) {
  const response = await fetch(base + path, {
    headers,
    signal: AbortSignal.timeout(5000),
  });
  const body = await response.json();
  assert.equal(response.headers.get("cache-control"), "no-store");
  return { response, body };
}
if (mode === "client") {
  // Each legitimate client is below the former 120/min quota; together they exceed it.
  for (let i = 0; i < 80; i++) {
    const { response, body } = await get("/series");
    assert.equal(response.status, 200, `client request ${i + 1}`);
    assert.deepEqual(body, { items: [], nextCursor: null });
  }
  console.log(
    "80 public reads through Nginx passed from",
    Object.values(networkInterfaces())
      .flat()
      .filter((ip) => ip && !ip.internal)
      .map((ip) => ip.address),
  );
} else {
  // The two preceding clients used exactly 160 slots in the fresh API process.
  for (let i = 0; i < 1200 - 160; i++) {
    assert.equal((await get("/series?limit=0")).response.status, 400);
  }
  for (let i = 0; i < 5; i++) {
    const { response, body } = await get(i % 2 ? "/REGIONS" : "/series", {
      "X-Forwarded-For": `203.0.113.${i + 1}, 127.0.0.1`,
      "X-Real-IP": `198.51.100.${i + 1}`,
      Forwarded: `for="[2001:db8::${i + 1}]";proto=https`,
    });
    assert.equal(response.status, 429);
    assert.match(response.headers.get("retry-after"), /^[1-9]\d*$/);
    assert.equal(
      response.headers.get("content-type").split(";")[0],
      "application/problem+json",
    );
    assert.deepEqual(body, {
      type: "about:blank",
      title: "Too Many Requests",
      status: 429,
    });
  }
  for (const path of ["/health", "/openapi.json"]) {
    const probe = await fetch(base + path);
    assert.equal(probe.status, 200);
    await probe.arrayBuffer();
  }
  // Ensure window expiry cannot hide an accidentally lower/shared-peer quota.
  assert.ok(
    performance.now() - started < 45000,
    "security load must finish within one window",
  );
  console.log(
    "Global capacity enforced through Nginx despite rotated forged IP headers; probes remain available",
  );
}
