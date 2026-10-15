import { useEffect, useRef, useState } from "react";
import { init, use } from "echarts/core";
import { ScatterChart } from "echarts/charts";
import type { components } from "@wirtschaft/contracts";
import { OriginalValues } from "./FormulaChart";
import { safeUrl } from "./comparison";
import "./ComparisonChart";
use([ScatterChart]);
export type AnalysisRequest = components["schemas"]["AnalysisRequest"];
export type AnalysisResult =
  | components["schemas"]["AnalysisResult"]
  | components["schemas"]["SharedAnalysisResult"];
export function analysisOption(result: AnalysisResult, zero = false) {
  const scatter = result.mode === "scatter",
    x = result.series[result.x]!,
    y = result.series[result.y]!;
  const axis = (name: string) => ({
    type: "value",
    name,
    nameLocation: "middle",
    nameGap: 45,
    scale: !zero,
    ...(zero
      ? {
          min: (v: { min: number }) => Math.min(0, v.min),
          max: (v: { max: number }) => Math.max(0, v.max),
        }
      : {}),
  });
  return {
    animation: false,
    aria: { enabled: true },
    color: [
      "#0f766e",
      "#b45309",
      "#4338ca",
      "#be185d",
      "#0369a1",
      "#4d7c0f",
      "#a21caf",
      "#334155",
    ],
    grid: {
      left: 85,
      right: result.mode === "dual-axis" ? 85 : 30,
      top: 50,
      bottom: 110,
    },
    tooltip: {
      trigger: scatter ? "item" : "axis",
      renderMode: "richText",
      confine: true,
      formatter: (raw: { dataIndex: number } | { dataIndex: number }[]) => {
        const index = Array.isArray(raw)
          ? (raw[0]?.dataIndex ?? 0)
          : raw.dataIndex;
        const p = result.pairs[index];
        return scatter && p
          ? `${x.name}: ${p.x} ${x.unit}\n${y.name}: ${p.y} ${y.unit}\nX: ${p.xPeriod}; Y: ${p.yPeriod}`
          : [
              result.periods[index]?.periodStart,
              ...result.series.map(
                (s, i) =>
                  `${s.name}: ${result.periods[index]?.values[i]?.value ?? "Lücke"} ${s.unit}`,
              ),
            ].join("\n");
      },
    },
    legend: { bottom: 0, type: "scroll" },
    xAxis: scatter
      ? axis(`X: ${x.unit}`)
      : { type: "category", data: result.periods.map((p) => p.periodStart) },
    yAxis: scatter
      ? axis(`Y: ${y.unit}`)
      : [
          axis(
            `Links: ${result.series.find((s) => s.axis === "left")?.unit ?? ""}`,
          ),
          ...(result.mode === "dual-axis"
            ? [
                {
                  ...axis(
                    `Rechts: ${result.series.find((s) => s.axis === "right")?.unit ?? ""}`,
                  ),
                  position: "right",
                },
              ]
            : []),
        ],
    series: scatter
      ? [
          {
            type: "scatter",
            name: `${x.name} / ${y.name}`,
            symbolSize: 9,
            data: result.pairs.map((p) => [Number(p.x), Number(p.y)]),
          },
        ]
      : result.series.map((s, i) => ({
          name: s.name,
          type: "line",
          yAxisIndex: s.axis === "right" ? 1 : 0,
          connectNulls: false,
          lineStyle: { type: i % 2 ? "dashed" : "solid" },
          data: result.periods.map((p) =>
            p.values[i]!.value === null ? null : Number(p.values[i]!.value),
          ),
        })),
  };
}
export function AnalysisChart({
  result,
  chartType = "line",
  onWindowChange,
}: {
  result: AnalysisResult;
  chartType?: "line" | "table";
  onWindowChange?: (offset: number) => void;
}) {
  const element = useRef<HTMLDivElement>(null),
    [page, setPage] = useState(0),
    [zero, setZero] = useState(false);
  useEffect(() => {
    onWindowChange?.(page * 24);
  }, [page, onWindowChange]);
  useEffect(() => {
    if (!element.current || chartType === "table") return;
    const chart = init(element.current, undefined, { renderer: "svg" });
    chart.setOption(analysisOption(result, zero));
    const resize = () => chart.resize();
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(resize);
    observer?.observe(element.current);
    window.addEventListener("resize", resize);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", resize);
      chart.dispose();
    };
  }, [result, chartType, zero]);
  return (
    <section
      className="comparison-result analysis-result"
      aria-label="Fachübergreifendes Ergebnis"
    >
      <div className="section-heading">
        <div>
          <p className="eyebrow">Explorative Analyse · {result.mode}</p>
          <h2>Selbst gewählte Kennzahlen</h2>
        </div>
        <span className="badge">
          {result.series.length} Reihen · {result.periods.length} Perioden
        </span>
      </div>
      <p>
        {result.from} bis vor {result.to} · {result.alignment.policy} /{" "}
        {result.alignment.frequency} · Normalisierung:{" "}
        {result.normalization.method}
        {"basePeriod" in result.normalization
          ? ` · ${result.normalization.basePeriod}=100`
          : ""}
        . Stand: {result.snapshotAt}.
      </p>
      {result.warnings.map((w) => (
        <p key={w} className="warning">
          {w}
        </p>
      ))}
      <p>
        Lag {result.lag}: {result.lagDefinition}. Pearson:{" "}
        {result.association.pearson ??
          `nicht definiert (${result.association.reason ?? "nicht angefordert"})`}
        ; N = {result.association.n}; fehlende Paare:{" "}
        {result.association.missingPairs} / {result.association.candidatePairs}.
        Paarweiser Ausschluss; keine Interpolation.
      </p>
      {result.periods.every((p) => p.values.every((v) => v.value === null)) && (
        <p role="status">
          Keine Daten für den gewählten Zeitraum und Abgleich.
        </p>
      )}
      {chartType !== "table" && (
        <>
          <div
            className="chart"
            ref={element}
            role="img"
            aria-label={
              result.mode === "scatter"
                ? "Scatterplot der gewählten X/Y-Werte; Periodenpaare in der Tabelle."
                : "Überlagerung mit explizit beschrifteten Achsen; genaue Werte in der Tabelle."
            }
          />
          <label>
            Achsenbeginn
            <select
              value={zero ? "zero" : "auto"}
              onChange={(e) => setZero(e.target.value === "zero")}
            >
              <option value="auto">Automatisch (Datenspanne)</option>
              <option value="zero">Null einschließen</option>
            </select>
          </label>
          <button onClick={() => setZero(false)}>Skalen zurücksetzen</button>
          <p className="muted">
            Grafikkoordinaten sind Darstellungszahlen; Dezimalwerte in der
            Tabelle sind maßgeblich.
          </p>
        </>
      )}
      <div
        className="table-scroll"
        tabIndex={0}
        aria-label="Analysetabelle horizontal scrollen"
      >
        <table>
          <caption>
            Exakte Analysewerte · Transformation und Einheit je Reihe
          </caption>
          <thead>
            <tr>
              <th>Periode</th>
              {result.series.map((s) => (
                <th key={s.index}>
                  {s.name} · {s.unit} · {s.axis}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {result.periods.slice(page * 24, (page + 1) * 24).map((p) => (
              <tr key={p.periodStart}>
                <th>
                  {p.periodStart} – {p.periodEnd}
                </th>
                {p.values.map((v, i) => (
                  <td key={i}>
                    <strong>{v.value ?? "—"}</strong>
                    <small>
                      {v.missingReason ??
                        (result.series[i]!.kind === "derived" ||
                        result.normalization.method !== "none" ||
                        result.series[i]!.frequency !==
                          result.alignment.frequency
                          ? "berechnet"
                          : "gemessen")}
                    </small>
                    <small>Quellperioden: {v.sourcePeriods.join(", ")}</small>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {result.mode === "scatter" && (
        <div className="table-scroll" tabIndex={0}>
          <table>
            <caption>Vollständige X/Y-Paare mit Zeitversatz</caption>
            <thead>
              <tr>
                <th>X-Periode</th>
                <th>Y-Periode</th>
                <th>X · {result.series[result.x]!.unit}</th>
                <th>Y · {result.series[result.y]!.unit}</th>
              </tr>
            </thead>
            <tbody>
              {result.pairs.slice(page * 24, (page + 1) * 24).map((p) => (
                <tr key={p.xPeriod}>
                  <td>{p.xPeriod}</td>
                  <td>{p.yPeriod}</td>
                  <td>{p.x}</td>
                  <td>{p.y}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <nav aria-label="Analyseblätter">
        <button disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
          Vorheriges Analyseblatt
        </button>
        <span>
          Blatt {page + 1} von{" "}
          {Math.max(1, Math.ceil(result.periods.length / 24))}
        </span>
        <button
          disabled={(page + 1) * 24 >= result.periods.length}
          onClick={() => setPage((p) => p + 1)}
        >
          Nächstes Analyseblatt
        </button>
      </nav>
      <details open>
        <summary>Definitionen, Transformationen und Quellen</summary>
        <div className="source-grid">
          {result.series.map((s) => (
            <article key={s.index}>
              <h3>
                {s.name} ·{" "}
                {s.kind === "derived" ? "Berechnete Formel" : "Messreihe"}
              </h3>
              <p>{s.steps.join(" → ")}</p>
              <p>
                Basiswert: {s.baseline ?? "—"}; Mittelwert: {s.mean ?? "—"};
                Standardabweichung: {s.standardDeviation ?? "—"}.
              </p>
              {s.formula && "formulaVersionId" in s.formula && (
                <p>
                  Fixierte Formelversion: {s.formula.versionNo} (
                  {s.formula.formulaVersionId}).
                </p>
              )}
              {s.review && (
                <p>
                  Geprüfte Semantik: {s.review.kind} / {s.review.periodBasis},
                  Skala {s.review.scale}, {s.review.currency ?? "keine Währung"}
                  , {s.review.priceBasis}. {s.review.citation}
                </p>
              )}
            </article>
          ))}
        </div>
        {result.sources.map(({ series: s, observations }) => (
          <article key={s.id}>
            <h3>
              {s.region.name} · {s.indicator.name}
            </h3>
            <p>{s.indicator.definition}</p>
            <p>
              Einheit {s.unit}; Basis {s.baseYear ?? "unbekannt"}; {s.frequency}
              ; {s.seasonalAdjustment}; {s.timeZone}; {s.methodology}. Region{" "}
              {s.region.kind} / {s.region.code}.
            </p>
            <p>
              {s.dataset.attribution} {s.dataset.description}
            </p>
            <a
              href={safeUrl(s.dataset.sourceUrl ?? s.dataset.source.url)}
              target="_blank"
              rel="noreferrer"
            >
              {s.dataset.source.name}
            </a>
            {" · "}
            <a
              href={safeUrl(s.dataset.source.licenseUrl)}
              target="_blank"
              rel="noreferrer"
            >
              Lizenz: {s.dataset.source.license ?? "nicht angegeben"}
            </a>
            <OriginalValues observations={observations} />
          </article>
        ))}
      </details>
    </section>
  );
}
