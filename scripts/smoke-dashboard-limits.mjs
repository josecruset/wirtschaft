// Piped to an isolated test container. No sessions, secrets or private payloads.
import assert from "node:assert/strict";
const base = "http://web:8080/api/v1";
for (let i = 0; i < 240; i++) {
  const r = await fetch(base + "/dashboards", {
    headers: {
      "X-Forwarded-For": `192.0.2.${(i % 250) + 1}`,
      "X-User-Id": "00000000-0000-4000-8000-000000000001",
      "X-Admin": "true",
    },
  });
  assert.equal(r.status, 401);
  assert.equal(r.headers.get("cache-control"), "no-store");
  await r.arrayBuffer();
}
const denied = await fetch(base + "/dashboards", {
  headers: { "X-Forwarded-For": "203.0.113.99" },
});
assert.equal(denied.status, 429);
assert.match(denied.headers.get("retry-after"), /^[1-9]\d*$/);
await denied.arrayBuffer();
for (const [path, status] of [
  ["/users/me", 401],
  ["/series", 200],
]) {
  const response = await fetch(base + path);
  assert.equal(response.status, status);
  await response.arrayBuffer();
}
console.log(
  "Independent dashboard budget through Nginx resists spoofed identities; anonymous statistics/auth remain available",
);
