import { useEffect, useRef, useState } from "react";
import type { components } from "@wirtschaft/contracts";
import { dashboardRequest } from "./Dashboards";
import {
  AnalysisChart,
  type AnalysisRequest,
  type AnalysisResult,
} from "./AnalysisChart";
import { seriesLabel, type ComparisonRequest, type Series } from "./comparison";
export function CrossExplorer({
  selected,
  metadata,
  from,
  to,
  authenticated,
  onCandidate,
  edit,
  onRemoveMeasurement,
}: {
  selected: ComparisonRequest["series"];
  metadata: Record<string, Series>;
  from: string;
  to: string;
  authenticated: boolean;
  onCandidate: (r: AnalysisRequest | null) => void;
  edit?: AnalysisRequest | null;
  onRemoveMeasurement?: (id: string) => void;
}) {
  const [config, setConfig] = useState<AnalysisRequest>(() => ({
    kind: "analysis",
    inputs: selected.map((s) => ({ ...s, axis: "left", aggregation: "none" })),
    from,
    to,
    mode: "scatter",
    alignment: { policy: "exact", frequency: "monthly" },
    normalization: { method: "none" },
    lag: 0,
    x: 0,
    y: 1,
    correlate: true,
  }));
  const [result, setResult] = useState<AnalysisResult | null>(null),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  const [formulas, setFormulas] = useState<
      components["schemas"]["FormulaList"]["items"]
    >([]),
    [formulaId, setFormulaId] = useState("");
  const generation = useRef(0);
  useEffect(() => {
    onCandidate(null);
    return () => {
      generation.current++;
    };
  }, [onCandidate]);
  const selectionKey = JSON.stringify(selected),
    lastSelection = useRef(selectionKey);
  useEffect(() => {
    if (lastSelection.current === selectionKey) return;
    lastSelection.current = selectionKey;
    const fresh = JSON.parse(selectionKey) as ComparisonRequest["series"];
    generation.current++;
    setConfig((c) => {
      const kept = c.inputs.filter(
        (i) =>
          !("seriesId" in i) || fresh.some((s) => s.seriesId === i.seriesId),
      );
      const added = fresh
        .filter(
          (s) =>
            !kept.some((i) => "seriesId" in i && i.seriesId === s.seriesId),
        )
        .map((s) => ({
          ...s,
          axis: "left" as const,
          aggregation: "none" as const,
        }));
      const inputs = [...kept, ...added];
      const x = Math.max(0, inputs.indexOf(c.inputs[c.x]!)),
        oldY = inputs.indexOf(c.inputs[c.y]!);
      const y = oldY >= 0 && oldY !== x ? oldY : x === 0 ? 1 : 0;
      return { ...c, inputs, x, y };
    });
    setResult(null);
    onCandidate(null);
  }, [selectionKey, onCandidate]);
  useEffect(() => {
    if (edit) {
      setConfig(edit);
      setResult(null);
      onCandidate(null);
      generation.current++;
    }
  }, [edit, onCandidate]);
  useEffect(() => {
    if (!authenticated) {
      setFormulas([]);
      return;
    }
    let active = true;
    void dashboardRequest<components["schemas"]["FormulaList"]>("/formulas")
      .then((d) => {
        if (active) setFormulas(d.items);
      })
      .catch(() => {
        if (active) setMessage("Eigene Formeln derzeit nicht verfügbar.");
      });
    return () => {
      active = false;
    };
  }, [authenticated]);
  function update(patch: Partial<AnalysisRequest>) {
    generation.current++;
    setConfig((c) => ({ ...c, ...patch }));
    setResult(null);
    onCandidate(null);
    setMessage("");
  }
  const names = config.inputs.map((i) =>
    "seriesId" in i
      ? metadata[i.seriesId]
        ? seriesLabel(metadata[i.seriesId]!)
        : i.seriesId
      : `${formulas.find((f) => f.versions.some((v) => v.id === i.formulaVersionId))?.name ?? "Eigene Formel"} · fixierte Version`,
  );
  return (
    <section className="cross-builder" aria-label="Fachübergreifende Analyse">
      <p>
        Frei gewählte Messreihen und eigene Formeln. Wählen Sie Achsen und
        statistischen Zeitabgleich ausdrücklich. Pro Kopf, % des BIP,
        Preisbereinigung und Wachstum erstellen Sie im vorhandenen Formeleditor;
        hier lässt sich deren genaue Version kombinieren.
      </p>
      <ol className="selected-series">
        {config.inputs.map((i, index) => (
          <li key={"seriesId" in i ? i.seriesId : i.formulaVersionId}>
            <strong>
              {names[index]} ·{" "}
              {"seriesId" in i ? "Messreihe" : "Berechnete Formel"}
            </strong>
            {"seriesId" in i && (
              <details>
                <summary>Exakte Analyse-Revision (optional)</summary>
                <label>
                  Analyserevision Reihe {index + 1}
                  <input
                    type="number"
                    min={1}
                    max={2147483647}
                    value={i.revisionNo ?? ""}
                    onChange={(e) =>
                      update({
                        inputs: config.inputs.map((v, n) =>
                          n === index
                            ? {
                                seriesId: i.seriesId,
                                axis: i.axis,
                                aggregation: i.aggregation,
                                ...(e.target.value
                                  ? { revisionNo: Number(e.target.value) }
                                  : {}),
                              }
                            : v,
                        ),
                      })
                    }
                  />
                </label>
                <label>
                  Analysevintage Reihe {index + 1}
                  <input
                    maxLength={200}
                    value={i.sourceVintage ?? ""}
                    onChange={(e) =>
                      update({
                        inputs: config.inputs.map((v, n) =>
                          n === index
                            ? {
                                seriesId: i.seriesId,
                                axis: i.axis,
                                aggregation: i.aggregation,
                                ...(e.target.value
                                  ? { sourceVintage: e.target.value }
                                  : {}),
                              }
                            : v,
                        ),
                      })
                    }
                  />
                </label>
              </details>
            )}
            {config.mode === "dual-axis" && (
              <label>
                Achse Reihe {index + 1}
                <select
                  value={i.axis}
                  onChange={(e) =>
                    update({
                      inputs: config.inputs.map((v, n) =>
                        n === index
                          ? { ...v, axis: e.target.value as "left" | "right" }
                          : v,
                      ),
                    })
                  }
                >
                  <option value="left">Links</option>
                  <option value="right">Rechts</option>
                </select>
              </label>
            )}
            <label>
              Aggregation Reihe {index + 1}
              <select
                value={i.aggregation}
                onChange={(e) =>
                  update({
                    inputs: config.inputs.map((v, n) =>
                      n === index
                        ? {
                            ...v,
                            aggregation: e.target.value as
                              "none" | "sum" | "end",
                          }
                        : v,
                    ),
                  })
                }
              >
                <option value="none">Keine · exakte Frequenz</option>
                <option value="sum">Summe · geprüfter Fluss</option>
                <option value="end">Periodenende · geprüfter Bestand</option>
              </select>
            </label>
            <button
              disabled={index === 0}
              aria-label={`Analysereihe ${index + 1} nach oben`}
              onClick={() => {
                const inputs = [...config.inputs];
                [inputs[index - 1], inputs[index]] = [
                  inputs[index]!,
                  inputs[index - 1]!,
                ];
                const moved = (n: number) =>
                  n === index ? index - 1 : n === index - 1 ? index : n;
                update({ inputs, x: moved(config.x), y: moved(config.y) });
              }}
            >
              Nach oben
            </button>
            <button
              aria-label={`Analysereihe ${index + 1} entfernen`}
              onClick={() => {
                update({
                  inputs: config.inputs.filter((_, n) => n !== index),
                  x: 0,
                  y: 1,
                });
                if ("seriesId" in i) onRemoveMeasurement?.(i.seriesId);
              }}
            >
              Entfernen
            </button>
          </li>
        ))}
      </ol>
      {authenticated && (
        <div>
          <label>
            Eigene Formelversion
            <select
              value={formulaId}
              onChange={(e) => setFormulaId(e.target.value)}
            >
              <option value="">Formelversion wählen</option>
              {formulas.flatMap((f) =>
                f.versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    {f.name} · Version {v.versionNo}
                  </option>
                )),
              )}
            </select>
          </label>
          <button
            disabled={
              !formulaId ||
              config.inputs.length >= 8 ||
              config.inputs.some(
                (i) =>
                  "formulaVersionId" in i && i.formulaVersionId === formulaId,
              )
            }
            onClick={() =>
              update({
                inputs: [
                  ...config.inputs,
                  {
                    formulaVersionId: formulaId,
                    axis: "left",
                    aggregation: "none",
                  },
                ],
              })
            }
          >
            Formelversion hinzufügen
          </button>
          <button
            onClick={() =>
              void dashboardRequest<components["schemas"]["FormulaList"]>(
                "/formulas",
              )
                .then((d) => setFormulas(d.items))
                .catch(() =>
                  setMessage("Formeln konnten nicht geladen werden."),
                )
            }
          >
            Formelliste aktualisieren
          </button>
        </div>
      )}
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const run = ++generation.current;
          setBusy(true);
          setMessage("");
          setResult(null);
          onCandidate(null);
          try {
            const data = await dashboardRequest<AnalysisResult>(
              "/analysis/explore",
              "POST",
              config,
            );
            if (run === generation.current) {
              setResult(data);
              onCandidate(config);
            }
          } catch (error) {
            if (run === generation.current)
              setMessage(
                error instanceof Error
                  ? error.message
                  : "Analyse fehlgeschlagen.",
              );
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="filters">
          <label>
            Analyse von
            <input
              type="date"
              required
              value={config.from}
              onChange={(e) => update({ from: e.target.value })}
            />
          </label>
          <label>
            Analyse bis (exklusive)
            <input
              type="date"
              required
              value={config.to}
              onChange={(e) => update({ to: e.target.value })}
            />
          </label>
        </div>
        <label>
          Analyseansicht
          <select
            value={config.mode}
            onChange={(e) => {
              const mode = e.target.value as AnalysisRequest["mode"];
              update({
                mode,
                inputs: config.inputs.map((i, n) => ({
                  ...i,
                  axis: mode === "dual-axis" && n === 1 ? "right" : "left",
                })),
              });
            }}
          >
            <option value="scatter">Scatterplot · X/Y-Beziehung</option>
            <option value="overlay">
              Überlagerung · gemeinsame kompatible Achse
            </option>
            <option value="dual-axis">
              Doppelachsen · unabhängige beschriftete Skalen
            </option>
          </select>
        </label>
        <div className="filters">
          <label>
            Zeitabgleich
            <select
              value={config.alignment.policy}
              onChange={(e) =>
                update({
                  alignment: {
                    ...config.alignment,
                    policy: e.target.value as "exact" | "aggregate",
                  },
                })
              }
            >
              <option value="exact">Exakte Perioden</option>
              <option value="aggregate">
                Explizite Aggregation · Informationsverlust
              </option>
            </select>
          </label>
          <label>
            Zielfrequenz
            <select
              value={config.alignment.frequency}
              onChange={(e) =>
                update({
                  alignment: {
                    ...config.alignment,
                    frequency: e.target
                      .value as AnalysisRequest["alignment"]["frequency"],
                  },
                })
              }
            >
              {["daily", "weekly", "monthly", "quarterly", "annual"].map(
                (f) => (
                  <option key={f}>{f}</option>
                ),
              )}
            </select>
          </label>
        </div>
        <p className="muted">
          Kein Upsampling, Interpolieren oder Auffüllen. Summe nur vollständiger
          Flussperioden; letzter Wert nur geprüfter Bestände. Raten und
          gewichtete Indizes ohne belegte Gewichte werden abgelehnt.
        </p>
        <label>
          Normalisierung
          <select
            value={config.normalization.method}
            onChange={(e) =>
              update({
                normalization:
                  e.target.value === "index"
                    ? { method: "index", basePeriod: config.from }
                    : { method: e.target.value as "none" | "zscore" },
              })
            }
          >
            <option value="none">Keine · Originaleinheiten</option>
            <option value="index">Gemeinsame Basis = 100 · berechnet</option>
            <option value="zscore">
              Z-Score · Fenster mit Populationsstreuung
            </option>
          </select>
        </label>
        {config.normalization.method === "index" && (
          <label>
            Gemeinsame Analysebasis
            <input
              required
              type="date"
              value={config.normalization.basePeriod}
              onChange={(e) =>
                update({
                  normalization: {
                    method: "index",
                    basePeriod: e.target.value,
                  },
                })
              }
            />
          </label>
        )}
        <div className="filters">
          <label>
            X-Reihe
            <select
              value={config.x}
              onChange={(e) => update({ x: Number(e.target.value) })}
            >
              {names.map((n, i) => (
                <option key={i} value={i}>
                  {i + 1} · {n}
                </option>
              ))}
            </select>
          </label>
          <label>
            Y-Reihe
            <select
              value={config.y}
              onChange={(e) => update({ y: Number(e.target.value) })}
            >
              {names.map((n, i) => (
                <option key={i} value={i}>
                  {i + 1} · {n}
                </option>
              ))}
            </select>
          </label>
          <label>
            Zeitversatz Y (Zielperioden)
            <input
              type="number"
              min={-12}
              max={12}
              value={config.lag}
              onChange={(e) => update({ lag: Number(e.target.value) })}
            />
          </label>
        </div>
        <p>
          x(t) mit y(t + Lag); positives Lag: Y später. Negatives Lag: Y früher.
          Fehlende Perioden werden paarweise ausgeschlossen.
        </p>
        <label>
          <input
            type="checkbox"
            checked={config.correlate}
            onChange={(e) => update({ correlate: e.target.checked })}
          />
          Pearson-Korrelation · keine Kausalität
        </label>
        <button
          className="primary"
          type="submit"
          disabled={
            busy ||
            config.inputs.length < 2 ||
            config.inputs.length > 8 ||
            config.x === config.y
          }
        >
          {busy ? "Analyse wird berechnet …" : "Analyse berechnen"}
        </button>
      </form>
      {config.inputs.length > 8 && (
        <p role="alert">
          Maximal acht Analyse-Eingaben. Entfernen Sie eine Reihe oder
          Formelversion.
        </p>
      )}
      {busy && (
        <p role="status">Messperioden, Rechte und Einheiten werden geprüft …</p>
      )}
      {message && <p role="alert">{message}</p>}
      {result && <AnalysisChart key={JSON.stringify(config)} result={result} />}
    </section>
  );
}
