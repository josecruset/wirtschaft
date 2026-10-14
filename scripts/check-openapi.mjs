import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import SwaggerParser from "@apidevtools/swagger-parser";
const document = JSON.parse(await readFile("openapi/generated.json", "utf8"));
await SwaggerParser.validate(document);
const planned = JSON.parse(await readFile("openapi/openapi.json", "utf8"));
await SwaggerParser.validate(planned);
assert.equal(document.openapi, "3.1.0");
assert.deepEqual(Object.keys(document.paths), ["/api/v1/health"]);
console.log(
  "Generated and reviewed draft OpenAPI 3.1 validated; contracts kept separate",
);
