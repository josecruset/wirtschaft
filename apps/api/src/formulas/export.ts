import { BadRequestException, PayloadTooLargeException } from "@nestjs/common";
import { canonical } from "../manifests/model";
export const MAX_EXPORT_BYTES = 2 * 1024 * 1024;
export const EXPORT_HEADER = [
  "recordType",
  "seriesId",
  "observationId",
  "periodStart",
  "periodEnd",
  "value",
  "unit",
  "status",
  "revisionNo",
  "sourceVintage",
  "sourceUrl",
  "attribution",
  "detail",
];
type Row = string[];
// Visible values are never converted to IEEE-754 or executable workbook formulas.
export function exportRows(
  result: Record<string, unknown>,
  evidence: string,
  offset: number,
  limit: number,
): Row[] {
  if (
    !Number.isInteger(offset) ||
    offset < 0 ||
    offset > 1999 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 2000
  )
    throw new BadRequestException();
  const m = JSON.parse(evidence),
    rows: Row[] = [EXPORT_HEADER];
  const periods = result.periods as {
    periodStart: string;
    periodEnd: string;
    value?: string | null;
    status?: string;
    values?: { value: string | null }[];
  }[];
  if (offset >= periods.length && periods.length)
    throw new BadRequestException();
  for (const p of periods.slice(offset, offset + limit)) {
    const values = p.values ?? [{ value: p.value ?? null }];
    values.forEach((v, i) =>
      rows.push([
        "display",
        p.values
          ? m.formatVersion === 3
            ? String(
                (result.series as { kind: string; metadata: { id: string } }[])[
                  i
                ]!.kind === "derived"
                  ? "derived"
                  : (result.series as { metadata: { id: string } }[])[i]!
                      .metadata.id,
              )
            : String(m.inputs[i].series.id)
          : "derived",
        "",
        p.periodStart,
        p.periodEnd,
        v.value ?? "",
        m.formatVersion === 3
          ? String((result.series as { unit: string }[])[i]!.unit)
          : String(result.unit),
        p.status ?? (v.value === null ? "gap" : "measured-or-index"),
        "",
        "",
        "",
        "",
        "",
      ]),
    );
  }
  if (m.formatVersion === 3) {
    for (const pair of (
      result.pairs as {
        xPeriod: string;
        yPeriod: string;
        x: string;
        y: string;
      }[]
    ).slice(offset, offset + limit))
      rows.push([
        "aligned-pair",
        "",
        "",
        pair.xPeriod,
        pair.yPeriod,
        pair.x,
        "X/Y; units in analysis metadata",
        "pairwise-complete",
        "",
        "",
        "",
        "",
        canonical(pair),
      ]);
    rows.push([
      "analysis-metadata",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      canonical({
        series: (
          result.series as {
            kind: string;
            name: string;
            unit: string;
            axis: string;
            steps: string[];
            baseline: string | null;
            mean: string | null;
            standardDeviation: string | null;
          }[]
        ).map(
          ({
            kind,
            name,
            unit,
            axis,
            steps,
            baseline,
            mean,
            standardDeviation,
          }) => ({
            kind,
            name,
            unit,
            axis,
            steps,
            baseline,
            mean,
            standardDeviation,
          }),
        ),
        association: result.association,
        lagDefinition: result.lagDefinition,
      }),
    ]);
  }
  // Complete calculation evidence includes out-of-window lag/baseline observations,
  // explicit grids/gaps and original decimal strings. No latest data is queried.
  for (const input of m.inputs) {
    const s = input.series;
    rows.push([
      "source",
      s.id,
      "",
      "",
      "",
      "",
      s.unit,
      "",
      "",
      "",
      s.dataset.sourceUrl ?? s.dataset.source.url ?? "",
      s.dataset.attribution ?? "",
      canonical(s),
    ]);
    for (const o of input.observations)
      rows.push([
        "observation",
        s.id,
        o.id,
        o.periodStart,
        o.periodEnd,
        o.value ?? "",
        s.unit,
        o.status,
        String(o.revisionNo),
        o.sourceVintage,
        o.sourceUrl ?? "",
        o.attribution ?? "",
        canonical(o),
      ]);
  }
  rows.push([
    "parameters",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    canonical({
      parameters: m.parameters,
      algorithm: m.algorithm,
      selectionCutoff: m.selectionCutoff ?? m.snapshotAt,
      versions: m.versions ?? [],
      semantics: m.semantics ?? {},
      offset,
      limit,
    }),
  ]);
  for (const g of m.grid ??
    m.sourceGrids.flatMap((grid: object[], index: number) =>
      grid.map((g) => ({ ...g, seriesId: m.inputs[index].series.id })),
    ))
    rows.push([
      "grid",
      g.seriesId ?? "",
      "",
      g.periodStart,
      g.periodEnd,
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      canonical(g.ids),
    ]);
  rows.push([
    "csv-policy",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "CSV cells beginning with spreadsheet triggers or whitespace are prefixed with a literal apostrophe. Import CSV value columns as text to retain decimal precision; XLSX uses explicit text cells. Re-saving CSV in spreadsheet software can change escaping and precision.",
  ]);
  if (
    rows.length > 18000 ||
    rows.some(
      (r) =>
        r.length !== EXPORT_HEADER.length || r.some((c) => c.length > 32767),
    )
  )
    throw new PayloadTooLargeException();
  return rows;
}
export function csvCell(value: string) {
  // Also cover full-width triggers, control characters and locale whitespace/BOM.
  const first = value.codePointAt(0) ?? 32;
  const safe =
    first < 32 || first === 127 || /^[\s=+\-@＝＋－＠]/u.test(value)
      ? "'" + value
      : value;
  return '"' + safe.replaceAll('"', '""') + '"';
}
function bounded(buffer: Buffer) {
  if (buffer.length > MAX_EXPORT_BYTES) throw new PayloadTooLargeException();
  return buffer;
}
export function csv(rows: Row[]) {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for (const row of rows) {
    const line = Buffer.from(row.map(csvCell).join(",") + "\r\n");
    bytes += line.length;
    if (bytes > MAX_EXPORT_BYTES) throw new PayloadTooLargeException();
    chunks.push(line);
  }
  return bounded(Buffer.concat(chunks));
}
function xml(value: string) {
  // ST_Xstring: preserve literal escape-looking text, CR, XML-forbidden controls
  // and lone UTF-16 surrogates without activating spreadsheet formulas.
  const escaped = value.replace(
    /_[xX][0-9a-fA-F]{4}_/g,
    (token) => "_x005F_" + token.slice(1),
  );
  return Array.from(escaped)
    .map((c) => {
      const n = c.codePointAt(0)!;
      return (n < 32 && ![9, 10].includes(n)) ||
        n === 0xfffe ||
        n === 0xffff ||
        (n >= 0xd800 && n <= 0xdfff)
        ? `_x${n.toString(16).toUpperCase().padStart(4, "0")}_`
        : c;
    })
    .join("")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}
function crc32(data: Buffer) {
  let crc = 0xffffffff;
  for (const b of data) {
    crc ^= b;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function zip(entries: [string, string][]) {
  const local: Buffer[] = [],
    central: Buffer[] = [];
  let offset = 0;
  for (const [path, text] of entries) {
    const name = Buffer.from(path),
      data = Buffer.from(text),
      crc = crc32(data);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50);
    h.writeUInt16LE(20, 4);
    h.writeUInt16LE(0x800, 6);
    h.writeUInt16LE(33, 12);
    h.writeUInt32LE(crc, 14);
    h.writeUInt32LE(data.length, 18);
    h.writeUInt32LE(data.length, 22);
    h.writeUInt16LE(name.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(0x800, 8);
    c.writeUInt16LE(33, 14);
    c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(data.length, 20);
    c.writeUInt32LE(data.length, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(offset, 42);
    local.push(h, name, data);
    central.push(c, name);
    offset += h.length + name.length + data.length;
    if (offset > MAX_EXPORT_BYTES) throw new PayloadTooLargeException();
  }
  const directory = Buffer.concat(central),
    end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return bounded(Buffer.concat([...local, directory, end]));
}
export function xlsx(rows: Row[]) {
  const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
    rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const declaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const parts = [declaration + `<worksheet xmlns="${main}"><sheetData>`];
  let size = Buffer.byteLength(parts[0]!);
  for (let r = 0; r < rows.length; r++) {
    let row = `<row r="${r + 1}">`;
    rows[r]!.forEach((v, c) => {
      if (v.length > 32767 || c >= 26) throw new PayloadTooLargeException();
      row += `<c r="${String.fromCharCode(65 + c)}${r + 1}" t="inlineStr"><is><t xml:space="preserve">${xml(v)}</t></is></c>`;
    });
    row += "</row>";
    size += Buffer.byteLength(row);
    if (size > MAX_EXPORT_BYTES) throw new PayloadTooLargeException();
    parts.push(row);
  }
  parts.push("</sheetData></worksheet>");
  const sheet = parts.join("");
  return zip([
    [
      "[Content_Types].xml",
      declaration +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
    ],
    [
      "_rels/.rels",
      declaration +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    ],
    [
      "xl/workbook.xml",
      declaration +
        `<workbook xmlns="${main}" xmlns:r="${rel}"><sheets><sheet name="Pinned data" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    ],
    [
      "xl/_rels/workbook.xml.rels",
      declaration +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    ],
    ["xl/worksheets/sheet1.xml", sheet],
  ]);
}
