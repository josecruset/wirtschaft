import { useEffect, useId, useRef, useState } from "react";
import { init } from "echarts/core";
import type { components } from "@wirtschaft/contracts";
import { safeUrl } from "./comparison";
export type FormulaResult =
  | components["schemas"]["SharedFormulaResult"]
  | components["schemas"]["FormulaResult"];
function expression(e: components["schemas"]["FormulaExpr"]): string {
  if (e.op === "input") return e.name;
  if (e.op === "decimal") return e.value;
  if (e.op === "change")
    return `change(${expression(e.value)}, ${e.lag} Perioden)`;
  if (e.op === "rebase")
    return `rebase(${expression(e.value)}, ${e.basePeriod}=100)`;
  return `${e.op}(${expression(e.left)}, ${expression(e.right)})`;
}
export function OriginalValues({
  observations,
}: {
  observations: components["schemas"]["ObservationDto"][];
}) {
  const [page, setPage] = useState(0);
  return (
    <details>
      <summary>Fixierte Originalmessungen anzeigen</summary>
      <div className="table-scroll">
        <table>
          <caption>Originalwerte und Revisionen</caption>
          <thead>
            <tr>
              <th>Beobachtung</th>
              <th>Von</th>
              <th>Bis</th>
              <th>Originalwert</th>
              <th>Status</th>
              <th>Revision / Vintage</th>
            </tr>
          </thead>
          <tbody>
            {observations.slice(page * 24, (page + 1) * 24).map((o) => (
              <tr key={o.id}>
                <td>{o.id}</td>
                <td>{o.periodStart}</td>
                <td>{o.periodEnd}</td>
                <td>{o.value ?? "Lücke"}</td>
                <td>
                  {o.status} {o.statusReason ?? ""}
                </td>
                <td>
                  {o.revisionNo} / {o.sourceVintage}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <button disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
        Vorherige Originalwerte
      </button>
      <button
        disabled={(page + 1) * 24 >= observations.length}
        onClick={() => setPage((p) => p + 1)}
      >
        Nächste Originalwerte
      </button>
    </details>
  );
}
export function FormulaChart({
  result,
  chartType,
  onWindowChange,
}: {
  result: FormulaResult;
  chartType: "line" | "table";
  onWindowChange?: (offset: number) => void;
}) {
  const element = useRef<HTMLDivElement>(null),
    title = useId();
  const [page, setPage] = useState(0);
  useEffect(() => {
    onWindowChange?.(page * 24);
  }, [page, onWindowChange]);
  useEffect(() => {
    if (chartType !== "line" || !element.current) return;
    const chart = init(element.current, undefined, { renderer: "svg" });
    chart.setOption({
      animation: false,
      aria: { enabled: true },
      grid: { left: 80, right: 24, bottom: 60 },
      tooltip: { trigger: "axis", renderMode: "richText", confine: true },
      xAxis: {
        type: "category",
        data: result.periods.map((p) => p.periodStart),
      },
      yAxis: { type: "value", scale: true, name: result.unit },
      series: [
        {
          name: result.name,
          type: "line",
          connectNulls: false,
          data: result.periods.map((p) =>
            p.value === null ? null : Number(p.value),
          ),
        },
      ],
    });
    const observer = new ResizeObserver(() => chart.resize());
    observer.observe(element.current);
    return () => {
      observer.disconnect();
      chart.dispose();
    };
  }, [result, chartType]);
  return (
    <section className="comparison-chart" aria-labelledby={title}>
      <h4 id={title}>
        {result.name} · Formelversion {result.versionNo}
      </h4>
      <p>
        Berechnet · {result.unit} · Aufnahmezeit {result.snapshotAt} ·{" "}
        {result.profile.id}, 60 Stellen, 10 Nachkommastellen, Half-even.
      </p>
      {chartType === "line" && (
        <div
          ref={element}
          className="chart"
          role="img"
          aria-label={`Berechnete Zeitreihe ${result.name}. Exakte Dezimalwerte in der Tabelle.`}
        />
      )}
      <div className="table-scroll">
        <table>
          <caption>Fixierte berechnete Werte · {result.unit}</caption>
          <thead>
            <tr>
              <th>Von</th>
              <th>Bis</th>
              <th>Wert</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {result.periods.slice(page * 24, (page + 1) * 24).map((p) => (
              <tr key={p.periodStart}>
                <td>{p.periodStart}</td>
                <td>{p.periodEnd}</td>
                <td>{p.value ?? "Lücke"}</td>
                <td>{p.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="pagination">
        <button disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
          Vorherige Formelwerte
        </button>
        <span>
          Seite {page + 1} /{" "}
          {Math.max(1, Math.ceil(result.periods.length / 24))}
        </span>
        <button
          disabled={(page + 1) * 24 >= result.periods.length}
          onClick={() => setPage((p) => p + 1)}
        >
          Nächste Formelwerte
        </button>
      </div>
      <details>
        <summary>Transformationen und Quellen</summary>
        {"definitions" in result && (
          <>
            <h5>Fixierte Formelversionen</h5>
            {result.definitions.map((v) => (
              <section key={v.id}>
                <p>
                  {v.name} · Version {v.versionNo} · {v.id}
                </p>
                <p>{expression(v.spec.ast)}</p>
                <ul>
                  {Object.entries(v.spec.bindings).map(([name, b]) => (
                    <li key={name}>
                      {name} ={" "}
                      {"seriesId" in b
                        ? `Originalreihe ${b.seriesId}`
                        : `Formelversion ${b.formulaVersionId}`}
                    </li>
                  ))}
                </ul>
              </section>
            ))}
            {Object.entries(result.semantics).map(([id, m]) => (
              <p key={id}>
                Geprüfte Einheit {id}: {m.kind}, {m.role},{" "}
                {m.currency ?? "keine Währung"}, Faktor {m.scale},{" "}
                {m.priceBasis}, {m.periodBasis}. Beleg: {m.citation}
              </p>
            ))}
          </>
        )}
        <ol>
          {result.steps.map((s, i) => (
            <li key={i}>
              {s.operator} → {s.unit}
            </li>
          ))}
        </ol>
        {result.sources.map(({ series: s, observations }) => (
          <section key={s.id}>
            <h5>
              {s.indicator.name} · {s.region.name}
            </h5>
            <p>
              {s.indicator.definition} · {s.unit} · {s.frequency} · {s.timeZone}{" "}
              · {s.seasonalAdjustment} · {s.methodology}
            </p>
            <p>
              Reihe {s.id} · {observations.length} fixierte Originalmessungen
              einschließlich Vorperioden. Vollständige Originalwerte und
              Revisionsbelege sind im Export enthalten.
            </p>
            <p>{s.dataset.attribution}</p>
            <OriginalValues observations={observations} />
            {safeUrl(s.dataset.sourceUrl) && (
              <a href={safeUrl(s.dataset.sourceUrl)!} rel="noreferrer">
                Originalquelle
              </a>
            )}{" "}
            ·{" "}
            {safeUrl(s.dataset.source.licenseUrl) && (
              <a href={safeUrl(s.dataset.source.licenseUrl)!} rel="noreferrer">
                {s.dataset.source.license ?? "Quellenlizenz"}
              </a>
            )}
          </section>
        ))}
      </details>
      {result.warnings.map((w) => (
        <p key={w} className="muted">
          {w}
        </p>
      ))}
    </section>
  );
}
