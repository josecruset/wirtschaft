import { useEffect, useState } from "react";
import type { components } from "@wirtschaft/contracts";
import type { Series } from "./comparison";
import { seriesLabel } from "./comparison";
import { dashboardRequest } from "./Dashboards";
import { FormulaChart } from "./FormulaChart";
type Expr = components["schemas"]["FormulaExpr"];
type Spec = components["schemas"]["FormulaSpec"];
type Doc = components["schemas"]["FormulaDocument"];
export type FormulaRequest = components["schemas"]["FormulaRequest"];
const leaf = (name: string): Expr => ({ op: "input", name });
const operators = [
  ["input", "Variable"],
  ["decimal", "Dezimalzahl"],
  ["add", "Addieren"],
  ["subtract", "Subtrahieren"],
  ["multiply", "Multiplizieren"],
  ["divide", "Dividieren"],
  ["change", "Prozentuale Veränderung"],
  ["rebase", "Indexbasis setzen"],
  ["per_capita", "Pro Kopf"],
  ["percent_gdp", "Prozent des BIP"],
  ["deflate", "Nominal → real"],
] as const;
function Expression({
  value,
  onChange,
  names,
  depth = 1,
}: {
  value: Expr;
  onChange: (v: Expr) => void;
  names: string[];
  depth?: number;
}) {
  const child = (v: Expr, set: (v: Expr) => void) => (
    <Expression value={v} onChange={set} names={names} depth={depth + 1} />
  );
  return (
    <fieldset className="formula-expression">
      <legend>Rechenschritt {depth}</legend>
      <label>
        Operation
        <select
          aria-label={`Operation Ebene ${depth}`}
          value={value.op}
          onChange={(e) => {
            const op = e.target.value as Expr["op"];
            if (op === "input") onChange(leaf(names[0] ?? "x"));
            else if (op === "decimal") onChange({ op, value: "1" });
            else if (op === "change")
              onChange({ op, value: leaf(names[0] ?? "x"), lag: 1 });
            else if (op === "rebase")
              onChange({
                op,
                value: leaf(names[0] ?? "x"),
                basePeriod: "2024-01-01",
              });
            else
              onChange({
                op,
                left: leaf(names[0] ?? "x"),
                right:
                  op === "multiply" || op === "divide"
                    ? { op: "decimal", value: "1" }
                    : leaf(names[1] ?? names[0] ?? "x"),
              });
          }}
        >
          {operators
            .filter(([op]) => depth < 8 || op === "input" || op === "decimal")
            .map(([op, label]) => (
              <option key={op} value={op}>
                {label}
              </option>
            ))}
        </select>
      </label>
      {value.op === "input" && (
        <label>
          Variable
          <select
            value={value.name}
            onChange={(e) => onChange({ ...value, name: e.target.value })}
          >
            {names.map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
      )}
      {value.op === "decimal" && (
        <label>
          Dezimalzahl
          <input
            inputMode="decimal"
            maxLength={32}
            value={value.value}
            onChange={(e) => onChange({ ...value, value: e.target.value })}
          />
        </label>
      )}
      {(value.op === "change" || value.op === "rebase") && (
        <>
          {value.op === "change" ? (
            <label>
              Vorperioden
              <input
                type="number"
                min={1}
                max={24}
                value={value.lag}
                onChange={(e) =>
                  onChange({ ...value, lag: Number(e.target.value) })
                }
              />
            </label>
          ) : (
            <label>
              Basisperiode
              <input
                type="date"
                value={value.basePeriod}
                onChange={(e) =>
                  onChange({ ...value, basePeriod: e.target.value })
                }
              />
            </label>
          )}
          {child(value.value, (v) => onChange({ ...value, value: v }))}
        </>
      )}
      {"left" in value && (
        <div className="formula-branches">
          {child(value.left, (v) => onChange({ ...value, left: v }))}
          {child(value.right, (v) => onChange({ ...value, right: v }))}
        </div>
      )}
    </fieldset>
  );
}
export function Formulas({
  authenticated,
  series,
  from,
  to,
  onCandidate,
}: {
  authenticated: boolean;
  series: Series[];
  from: string;
  to: string;
  onCandidate: (r: FormulaRequest | null) => void;
}) {
  const [list, setList] = useState<components["schemas"]["FormulaList"] | null>(
      null,
    ),
    [doc, setDoc] = useState<Doc | null>(null),
    [name, setName] = useState(""),
    [spec, setSpec] = useState<Spec>({
      formatVersion: 1,
      ast: leaf("x"),
      bindings: {},
    }),
    [versionId, setVersionId] = useState(""),
    [preview, setPreview] = useState<
      components["schemas"]["FormulaResult"] | null
    >(null),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  const [sharingReviewed, setSharingReviewed] = useState(false);
  const refresh = async () => setList(await dashboardRequest("/formulas"));
  useEffect(() => {
    if (authenticated) void refresh().catch((e) => setMessage(e.message));
  }, [authenticated]);
  useEffect(() => {
    setPreview(null);
    onCandidate(null);
  }, [from, to, onCandidate]);
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setMessage("");
    try {
      await action();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Aktion fehlgeschlagen.");
    } finally {
      setBusy(false);
    }
  }
  function editSpec(next: Spec) {
    setSpec(next);
    setPreview(null);
    onCandidate(null);
  }
  function adopt(d: Doc) {
    setDoc(d);
    setName(d.name);
    setSpec(d.versions[0]!.spec);
    setVersionId(d.versions[0]!.id);
    setPreview(null);
    onCandidate(null);
    setSharingReviewed(false);
  }
  if (!authenticated) return null;
  const selected = doc?.versions.find((v) => v.id === versionId);
  const dirty =
    !selected ||
    name !== selected.name ||
    JSON.stringify(spec) !== JSON.stringify(selected.spec);
  return (
    <section className="saved-dashboard" aria-label="Meine Formeln">
      <h2>Meine Formeln</h2>
      <p>
        Eigene, versionierte Berechnungen. Alle Variablen müssen verwendet
        werden. Gleiche Region, Frequenz, Kalender und Bereinigung sind
        erforderlich. Pro-Kopf-, BIP- und Realwert-Berechnungen benötigen
        fachlich geprüfte Nennerdaten. Fehlende Werte bleiben Lücken.
      </p>
      {list && (
        <p>
          Speicher: {list.usage.formulas}/20 aktive Formeln ·{" "}
          {list.usage.archivedFormulas} archiviert (maximal{" "}
          {list.usage.formulaHistoryLimit} insgesamt) · maximal 20
          unveränderliche Versionen je Formel. Löschen gibt einen aktiven Platz
          frei; historische Belege bleiben erhalten.
        </p>
      )}
      <div className="dashboard-list">
        <button
          disabled={busy}
          onClick={() => {
            setDoc(null);
            setName("");
            setVersionId("");
            editSpec({ formatVersion: 1, ast: leaf("x"), bindings: {} });
          }}
        >
          Neue Formel
        </button>
        {list?.items.map((f) => (
          <button
            key={f.id}
            disabled={busy}
            onClick={() =>
              void run(async () =>
                adopt(await dashboardRequest(`/formulas/${f.id}`)),
              )
            }
          >
            {f.name} · Formel öffnen
          </button>
        ))}
      </div>
      {message && <p role="alert">{message}</p>}
      <label>
        Formelname
        <input
          maxLength={120}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      {doc && (
        <label>
          Gespeicherte Formelversion
          <select
            value={versionId}
            onChange={(e) => {
              const v = doc.versions.find((v) => v.id === e.target.value)!;
              setVersionId(v.id);
              setSpec(v.spec);
              setName(v.name);
              setPreview(null);
              onCandidate(null);
            }}
          >
            {doc.versions.map((v) => (
              <option key={v.id} value={v.id}>
                Version {v.versionNo} · {v.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <fieldset>
        <legend>Variablen und Eingaben</legend>
        <p>
          Reihen aus dem aktuellen Katalogfilter; weitere Reihen lassen sich im
          Explorer laden. Formelabhängigkeiten verwenden immer die ausdrücklich
          gewählte Version.
        </p>
        {Object.entries(spec.bindings).map(([n, b]) => (
          <div key={n}>
            <label>
              Eingabe {n}
              <select
                value={
                  "seriesId" in b
                    ? "s:" + b.seriesId
                    : "f:" + b.formulaVersionId
                }
                onChange={(e) => {
                  const [kind, id] = e.target.value.split(":");
                  editSpec({
                    ...spec,
                    bindings: {
                      ...spec.bindings,
                      [n]:
                        kind === "s"
                          ? { seriesId: id! }
                          : { formulaVersionId: id! },
                    },
                  });
                }}
              >
                <optgroup label="Offizielle Reihen">
                  {series.map((s) => (
                    <option key={s.id} value={"s:" + s.id}>
                      {seriesLabel(s)}
                    </option>
                  ))}
                  {"seriesId" in b &&
                    !series.some((s) => s.id === b.seriesId) && (
                      <option value={"s:" + b.seriesId}>
                        Gespeicherte Reihe {b.seriesId}
                      </option>
                    )}
                </optgroup>
                <optgroup label="Eigene Formelversionen">
                  {list?.items.flatMap((f) =>
                    f.versions.map((v) => (
                      <option key={v.id} value={"f:" + v.id}>
                        {f.name} · Version {v.versionNo}
                      </option>
                    )),
                  )}
                </optgroup>
              </select>
            </label>
            <button
              disabled={busy}
              onClick={() => {
                const bindings = { ...spec.bindings };
                delete bindings[n];
                editSpec({ ...spec, bindings });
              }}
            >
              Variable {n} entfernen
            </button>
          </div>
        ))}
        <button
          disabled={
            busy || Object.keys(spec.bindings).length >= 8 || !series.length
          }
          onClick={() => {
            const n = ["x", "y", "z", "a", "b", "c", "d", "e"].find(
              (n) => !(n in spec.bindings),
            )!;
            editSpec({
              ...spec,
              bindings: { ...spec.bindings, [n]: { seriesId: series[0]!.id } },
            });
          }}
        >
          Variable hinzufügen
        </button>
      </fieldset>
      <Expression
        value={spec.ast}
        onChange={(ast) => editSpec({ ...spec, ast })}
        names={Object.keys(spec.bindings)}
      />
      <button
        disabled={busy || !name.trim() || !Object.keys(spec.bindings).length}
        onClick={() =>
          void run(async () => {
            const d = await dashboardRequest<Doc>(
              doc ? `/formulas/${doc.id}` : "/formulas",
              doc ? "PUT" : "POST",
              { name, spec },
              doc?.version,
            );
            adopt(d);
            await refresh();
            setMessage("Formelversion gespeichert.");
          })
        }
      >
        {doc ? "Neue Formelversion speichern" : "Formel erstellen"}
      </button>
      <button
        disabled={busy || !versionId || dirty}
        onClick={() =>
          void run(async () => {
            const r: FormulaRequest = {
              kind: "formula",
              formulaVersionId: versionId,
              from,
              to,
            };
            const p = await dashboardRequest<
              components["schemas"]["FormulaResult"]
            >("/formulas/preview", "POST", r);
            setPreview(p);
            onCandidate(r);
          })
        }
      >
        Formel berechnen
      </button>
      <p>
        Zeitraum aus dem Explorer: {from} bis {to} (exklusiv). Vorperioden
        werden ausdrücklich im Datenbeleg mitgespeichert. Eine spätere
        Formeländerung verändert gespeicherte Diagramme nicht.
      </p>
      {doc && (
        <>
          <label>
            <input
              type="checkbox"
              checked={sharingReviewed}
              onChange={(e) => setSharingReviewed(e.target.checked)}
            />
            Berechnete Ergebnisse und Quellen zur Weitergabe geprüft
          </label>
          <button
            disabled={busy || !sharingReviewed}
            onClick={() =>
              void run(async () => {
                const d = await dashboardRequest<Doc>(
                  `/formulas/${doc.id}/result-sharing`,
                  "POST",
                  { resultSharing: !doc.resultSharing },
                  doc.version,
                );
                setDoc(d);
                setSharingReviewed(false);
                setMessage(
                  d.resultSharing
                    ? "Berechnete Ergebnisse dürfen in separat freigegebenen Dashboard-Revisionen erscheinen. Alle Abhängigkeiten benötigen ebenfalls diese Freigabe."
                    : "Ergebnisfreigabe widerrufen. Geteilte Formel-Diagramme werden nicht mehr ausgeliefert.",
                );
              })
            }
          >
            {doc.resultSharing
              ? "Ergebnisfreigabe widerrufen"
              : "Berechnete Ergebnisse zur Freigabe zulassen"}
          </button>
          <button
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await dashboardRequest(
                  `/formulas/${doc.id}`,
                  "DELETE",
                  {},
                  doc.version,
                );
                setDoc(null);
                setName("");
                editSpec({ formatVersion: 1, ast: leaf("x"), bindings: {} });
                setVersionId("");
                await refresh();
                setMessage(
                  "Formel gelöscht; Revisionsbelege bleiben geschützt.",
                );
              })
            }
          >
            Formel löschen
          </button>
        </>
      )}
      {preview && (
        <>
          <p>
            Vorschau mit aktuellem Datenstand. Erst beim Speichern im Dashboard
            werden die vollständigen Datenbelege dauerhaft fixiert.
          </p>
          <FormulaChart result={preview} chartType="line" />
        </>
      )}
    </section>
  );
}
