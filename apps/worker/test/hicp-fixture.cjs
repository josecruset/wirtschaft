// Synthetic JSON-stat shapes only; these numbers are not official measurements.
function fixture(
  region = "DE",
  from = "2024-01",
  to = "2024-03",
  { revision = false, updated = "2025-01-15T11:00:00+0100" } = {},
) {
  const index = {},
    value = {};
  let month = from,
    position = 0;
  while (month <= to) {
    index[month] = position;
    value[position] = position === 0 && revision ? 99 : 100 + position;
    const [year, number] = month.split("-").map(Number);
    month = new Date(Date.UTC(year, number, 1)).toISOString().slice(0, 7);
    position++;
  }
  const dimension = {};
  for (const [key, code] of [
    ["freq", "M"],
    ["unit", "I25"],
    ["coicop18", "TOTAL"],
    ["geo", region],
  ])
    dimension[key] = { category: { index: { [code]: 0 } } };
  dimension.time = { category: { index } };
  return {
    version: "2.0",
    class: "dataset",
    source: "ESTAT",
    label: "Synthetic HICP fixture",
    updated,
    id: ["freq", "unit", "coicop18", "geo", "time"],
    size: [1, 1, 1, 1, position],
    dimension,
    value,
    extension: { id: "PRC_HICP_MINR", agencyId: "ESTAT" },
  };
}
function transport(transform = (x) => x) {
  return {
    sleep: async () => {},
    fetch: async (url) => {
      const query = new URL(url).searchParams;
      const data = transform(
        fixture(
          query.get("geo"),
          query.get("sinceTimePeriod"),
          query.get("untilTimePeriod"),
        ),
        query,
      );
      return new Response(
        typeof data === "string" ? data : JSON.stringify(data),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  };
}
module.exports = { fixture, transport };
