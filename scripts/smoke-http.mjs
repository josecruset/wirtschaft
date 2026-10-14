import assert from "node:assert/strict";
const base = process.env.SMOKE_BASE_URL;
if (!base) throw new Error("SMOKE_BASE_URL required");
const response = await fetch(base);
assert.equal(response.status, 200);
assert.match(
  response.headers.get("content-security-policy"),
  /default-src 'self'/,
);
const html = await response.text();
assert.match(html, /<title>Wirtschaft<\/title>/);
const asset = html.match(/src="([^" ]+\.js)"/)?.[1];
assert.ok(asset);
const assetResponse = await fetch(base + asset);
assert.equal(assetResponse.status, 200);
await assetResponse.arrayBuffer();
assert.deepEqual(await (await fetch(base + "/api/v1/health")).json(), {
  status: "ok",
});
assert.equal(
  (await (await fetch(base + "/api/v1/openapi.json")).json()).openapi,
  "3.1.0",
);
assert.equal(
  (
    await fetch(base + "/api/v1/dashboards", {
      headers: { Cookie: "session=forged" },
    })
  ).status,
  401,
);
assert.equal(
  (
    await fetch(base + "/api/v1/users/me", {
      headers: { Cookie: "session=forged", "X-Admin": "true" },
    })
  ).status,
  401,
);
console.log(
  "Web entrypoint, static asset, same-origin API, OpenAPI and fail-closed route smoke passed",
);

for (const endpoint of [
  "indicators",
  "regions",
  "sources",
  "datasets",
  "series",
]) {
  const result = await fetch(base + "/api/v1/" + endpoint);
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("cache-control"), "no-store");
  assert.deepEqual(await result.json(), { items: [], nextCursor: null });
}
assert.equal((await fetch(base + "/api/v1/series?limit=201")).status, 400);
assert.equal(
  (
    await fetch(
      base +
        "/api/v1/series/not-a-uuid/observations?from=2024-01-01&to=2024-04-01",
    )
  ).status,
  400,
);
console.log(
  "Anonymous public catalog (no published data), validated bounds and least-privilege API queries passed",
);
