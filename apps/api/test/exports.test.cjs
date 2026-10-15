const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const {
  csv,
  xlsx,
  csvCell,
  MAX_EXPORT_BYTES,
} = require("../dist/formulas/export");
test("CSV quotes delimiters/newlines and neutralizes ASCII, full-width and whitespace-prefixed spreadsheet triggers", () => {
  const malicious = [
    '=HYPERLINK("https://example.invalid","x")',
    "+1",
    "-99999999999999999999.1234567890",
    "@SUM(A1)",
    "\t=1",
    "\r=1",
    "\n=1",
    "＝1",
    "\ufeff=1",
    "  +1",
    'safe",=1',
  ];
  const bytes = csv([malicious]);
  const parsed = spawnSync(
    "python3",
    [
      "-c",
      "import csv,sys,json; print(json.dumps(next(csv.reader(sys.stdin))))",
    ],
    { input: bytes },
  );
  assert.equal(parsed.status, 0, parsed.stderr.toString());
  assert.deepEqual(
    JSON.parse(parsed.stdout),
    malicious.map((v, i) => (i < 10 ? "'" + v : v)),
  );
  assert.equal(
    csvCell("99999999999999999999.1234567890"),
    '"99999999999999999999.1234567890"',
  );
});
test("XLSX independently validates ZIP CRCs, OOXML parts, explicit text typing and exact precision without formulas or external relationships", () => {
  const values = [
    '=HYPERLINK("https://example.invalid","x")',
    "99999999999999999999.1234567890",
    "-0.1234567890",
    "<xml>&'\"",
    "\n",
    "\u0001",
    "\r\n",
    "_x003D_1+1 _x005F_ literal _X0041_",
  ];
  const bytes = xlsx([values]);
  const script = `import sys,io,zipfile,xml.etree.ElementTree as E,json,re
z=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))
assert z.testzip() is None
assert set(z.namelist())=={'[Content_Types].xml','_rels/.rels','xl/workbook.xml','xl/_rels/workbook.xml.rels','xl/worksheets/sheet1.xml'}
for n in z.namelist(): E.fromstring(z.read(n))
ns={'s':'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
s=E.fromstring(z.read('xl/worksheets/sheet1.xml'))
assert not s.findall('.//s:f',ns)
cells=s.findall('.//s:c',ns)
assert all(c.attrib['t']=='inlineStr' for c in cells)
for n in ['_rels/.rels','xl/_rels/workbook.xml.rels']:
 assert all(r.attrib.get('TargetMode')!='External' for r in E.fromstring(z.read(n)))
print(json.dumps([re.sub(r'_[xX]([0-9a-fA-F]{4})_',lambda m:chr(int(m.group(1),16)),c.find('s:is/s:t',ns).text) for c in cells]))`;
  const parsed = spawnSync("python3", ["-c", script], { input: bytes });
  assert.equal(parsed.status, 0, parsed.stderr.toString());
  assert.deepEqual(JSON.parse(parsed.stdout), values);
});
test("both export formats fail at bounded bytes/cell lengths instead of truncating precision or evidence", () => {
  assert.throws(
    () => csv([["x".repeat(MAX_EXPORT_BYTES + 1)]]),
    (e) => e.status === 413,
  );
  assert.throws(
    () => xlsx([["x".repeat(32768)]]),
    (e) => e.status === 413,
  );
  assert.throws(
    () => xlsx(Array.from({ length: 2000 }, () => ["x".repeat(2000)])),
    (e) => e.status === 413,
  );
});
