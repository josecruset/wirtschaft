import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import SwaggerParser from "@apidevtools/swagger-parser";
const document = JSON.parse(await readFile("openapi/generated.json", "utf8"));
await SwaggerParser.validate(document);
assert.equal(document.openapi, "3.1.0");
assert.deepEqual(Object.keys(document.paths), ["/api/v1/health"]);
console.log("Generated OpenAPI 3.1 validated; planned contract kept separate");
