import { readFile, writeFile } from "node:fs/promises";
const implemented = JSON.parse(
  await readFile("openapi/generated.json", "utf8"),
);
const planned = JSON.parse(await readFile("openapi/openapi.json", "utf8"));
// Preserve future specifications, synchronize all implemented operations and auth schemes.
const names = {
  IndicatorDto: "Indicator",
  RegionDto: "Region",
  SourceDto: "Source",
  DatasetDto: "Dataset",
  SeriesDto: "Series",
  ObservationDto: "Observation",
  ProblemResponse: "Problem",
};
function rename(value) {
  if (Array.isArray(value)) return value.map(rename);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      key === "$ref" && typeof item === "string"
        ? item.replace(
            /schemas\/(\w+)$/,
            (_whole, name) => "schemas/" + (names[name] ?? name),
          )
        : rename(item),
    ]),
  );
}
for (const [path, operations] of Object.entries(implemented.paths))
  planned.paths[path.replace(/^\/api\/v1/, "")] = rename(operations);
for (const [name, schema] of Object.entries(implemented.components.schemas))
  planned.components.schemas[names[name] ?? name] = rename(schema);
planned.components.securitySchemes = {
  ...planned.components.securitySchemes,
  ...implemented.components.securitySchemes,
};
await writeFile(
  "openapi/openapi.json",
  JSON.stringify(planned, null, 2) + "\n",
);
