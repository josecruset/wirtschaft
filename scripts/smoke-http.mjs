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
assert.equal((await fetch(base + asset)).status, 200);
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
  404,
);
console.log(
  "Web entrypoint, static asset, same-origin API, OpenAPI and fail-closed route smoke passed",
);
