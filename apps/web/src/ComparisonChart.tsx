import { indicatorNote } from "./indicatorNotes";
import { useEffect, useRef, useState, useId } from "react";
import { init, use } from "echarts/core";
import { LineChart } from "echarts/charts";
import {
  AriaComponent,
  GridComponent,
  LegendComponent,
  TooltipComponent,
} from "echarts/components";
import { SVGRenderer } from "echarts/renderers";
import {
  displayDate,
  safeUrl,
  seriesLabel,
  type Comparison,
} from "./comparison";
use([
  LineChart,
  AriaComponent,
  GridComponent,
  LegendComponent,
  TooltipComponent,
  SVGRenderer,
]);
const colors = [
  "#0f766e",
  "#b45309",
  "#4338ca",
  "#be185d",
  "#0369a1",
  "#4d7c0f",
  "#a21caf",
  "#334155",
];
export function chartOption(result: Comparison) {
  return {
    animation: false,
    color: colors,
    aria: { enabled: true },
    grid: { left: 70, right: 24, top: 24, bottom: 100 },
    legend: { bottom: 0, type: "scroll" },
    tooltip: {
      trigger: "axis",
      renderMode: "richText",
      confine: true,
      formatter: (params: { dataIndex: number }[]) => {
        const period = result.periods[params[0]?.dataIndex ?? 0];
        return period
          ? [
              displayDate(period.periodStart),
              ...period.values.map(
                (v, i) =>
                  `${result.series[i]!.metadata.region.name}: ${v.value ?? "Lücke"}`,
              ),
            ].join("\n")
          : "";
      },
    },
    xAxis: {
      type: "category",
      boundaryGap: false,
      data: result.periods.map((p) => displayDate(p.periodStart)),
    },
    yAxis: {
      type: "value",
      scale: true,
      name:
        result.mode === "index"
          ? `${result.basePeriod}=100`
          : `${result.unit}${result.series[0]?.metadata.baseYear ? ` (${result.series[0].metadata.baseYear}=100)` : ""}`,
    },
    series: result.series.map((s, i) => ({
      name: seriesLabel(s.metadata),
      type: "line",
      connectNulls: false,
      showSymbol: true,
      symbolSize: 7,
      lineStyle: { type: i % 2 ? "dashed" : "solid", width: 2 },
      data: result.periods.map((p) =>
        p.values[i]!.value === null ? null : Number(p.values[i]!.value),
      ),
    })),
  };
}
export function SeriesPlot({
  result,
  label = "Liniendiagramm der ausgewählten Reihen; Lücken bleiben unverbunden. Exakte Werte in der Datentabelle.",
}: {
  result: Comparison;
  label?: string;
}) {
  const element = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!element.current) return;
    const chart = init(element.current, undefined, { renderer: "svg" });
    chart.setOption(chartOption(result));
    const resize = () => chart.resize();
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(resize);
    if (element.current) observer?.observe(element.current);
    window.addEventListener("resize", resize);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", resize);
      chart.dispose();
    };
  }, [result]);
  return <div className="chart" ref={element} role="img" aria-label={label} />;
}
export function ComparisonChart({
  result,
  chartType,
  onWindowChange,
  compact = false,
}: {
  result: Comparison;
  chartType: "line" | "table";
  compact?: boolean;
  onWindowChange?: (offset: number) => void;
}) {
  const titleId = useId();
  const [page, setPage] = useState(0);
  useEffect(() => {
    onWindowChange?.(page * 24);
  }, [page, onWindowChange]);
  const pageCount = Math.max(1, Math.ceil(result.periods.length / 24));
  const currentPage = Math.min(page, pageCount - 1);
  return (
    <section className="comparison-result" aria-labelledby={titleId}>
      <div className="section-heading">
        <div>
          <p className="eyebrow">
            {result.series.length === 1
              ? "Veröffentlichte Zeitreihe"
              : "Öffentlicher Vergleich"}
          </p>
          <h2 id={titleId}>
            {result.mode === "index"
              ? `Gemeinsame Indexbasis · ${displayDate(result.basePeriod!)}`
              : result.series.length === 1
                ? "Originalwerte der Zeitreihe"
                : "Gemessene Index- und Kennzahlenniveaus"}
          </h2>
        </div>
        <span className="badge">
          {result.series.length}{" "}
          {result.series.length === 1 ? "Reihe" : "Reihen"} ·{" "}
          {result.periods.length} Perioden
        </span>
      </div>
      <p>
        Zeitraum: {displayDate(result.from)} bis vor {displayDate(result.to)}.
        Einheit: {result.unit}.{" "}
        {result.mode === "index"
          ? "Berechneter Index · Basisperiode = 100."
          : "Originalwerte ohne Umrechnung."}
      </p>
      {result.periods.every((p) => p.values.every((v) => v.value === null)) && (
        <p role="status">
          Keine gemessenen Werte im gewählten Zeitraum. Bitte Zeitraum oder
          Datenstand ändern.
        </p>
      )}
      {chartType === "line" && <SeriesPlot result={result} />}
      <p className="muted">
        Die Grafik verwendet gerundete Darstellungszahlen. Die Tabelle bewahrt
        exakte Dezimalwerte. Lücken werden weder interpoliert noch durch Null
        ersetzt.
      </p>
      <details open={!compact || chartType === "table"}>
        <summary>Datentabelle · exakte Werte und Revisionen</summary>
        <div
          className="table-scroll"
          tabIndex={0}
          aria-label="Datentabelle horizontal scrollen"
        >
          <table>
            <caption>
              Werte in {result.unit};{" "}
              {result.mode === "index"
                ? `berechnet (${result.basePeriod}=100)`
                : "gemessen"}
              . Originalstatus und Revision je Wert.
            </caption>
            <thead>
              <tr>
                <th scope="col">Periodenbeginn</th>
                {result.series.map((s) => (
                  <th key={s.metadata.id} scope="col">
                    {seriesLabel(s.metadata)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {result.periods
                .slice(currentPage * 24, (currentPage + 1) * 24)
                .map((p) => (
                  <tr key={p.periodStart}>
                    <th scope="row">{displayDate(p.periodStart)}</th>
                    {p.values.map((v, i) => (
                      <td key={result.series[i]!.metadata.id}>
                        <strong>{v.value ?? "—"}</strong>
                        <small>
                          {v.observation
                            ? `${v.observation.status} · Revision ${v.observation.revisionNo} · ${v.observation.sourceVintage}`
                            : "keine Beobachtung"}
                        </small>
                        {v.observation?.statusReason && (
                          <small>{v.observation.statusReason}</small>
                        )}
                        {result.mode === "index" && v.observation && (
                          <small>Original: {v.observation.value ?? "—"}</small>
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
        <nav aria-label="Tabellenblätter">
          <button
            disabled={currentPage === 0}
            onClick={() => setPage(currentPage - 1)}
          >
            Vorheriges Blatt
          </button>
          <span>
            Blatt {currentPage + 1} von {pageCount}
          </span>
          <button
            disabled={currentPage + 1 >= pageCount}
            onClick={() => setPage(currentPage + 1)}
          >
            Nächstes Blatt
          </button>
        </nav>
      </details>
      <details open={!compact} className="methodology">
        <summary>Definitionen, Quellen und Vergleichsregeln</summary>
        <p>
          Datenstand (DB-Aufnahmezeit, UTC): {result.snapshotAt}. Eine
          gemeinsame Datenbanksicht für alle Reihen; keine Aussage über
          vollständig archivierte amtliche Releases. Der Zeitstempel allein
          garantiert keine exakte spätere Wiederholung; dafür müssen die
          verwendeten Messwertrevisionen fixiert werden.
        </p>
        {result.warnings.map((w) => (
          <p key={w} className="warning">
            {w}
          </p>
        ))}
        <div className="source-grid">
          {result.series.map(({ metadata: s, baseline }) => (
            <article key={s.id}>
              <h3>
                {s.region.name} · {s.indicator.name}
              </h3>
              <p>{indicatorNote(s.indicator)}</p>
              <p className="muted">
                Amtliche Originaldefinition: {s.indicator.definition}
              </p>
              <dl>
                <dt>Einheit / Basis</dt>
                <dd>
                  {s.unit} / {s.baseYear ?? "unbekannt"}
                </dd>
                <dt>Frequenz / Bereinigung</dt>
                <dd>
                  {s.frequency} / {s.seasonalAdjustment}
                </dd>
                <dt>Methodik / Zeitzone</dt>
                <dd>
                  {s.methodology} / {s.timeZone}
                </dd>
              </dl>
              <p>{s.dataset.attribution}</p>
              <p>{s.dataset.description}</p>
              {safeUrl(s.dataset.sourceUrl) && (
                <a
                  href={safeUrl(s.dataset.sourceUrl)}
                  target="_blank"
                  rel="noreferrer"
                >
                  Quelle
                </a>
              )}{" "}
              {safeUrl(s.dataset.methodologyUrl) && (
                <a
                  href={safeUrl(s.dataset.methodologyUrl)}
                  target="_blank"
                  rel="noreferrer"
                >
                  Methodik
                </a>
              )}{" "}
              {safeUrl(s.dataset.source.licenseUrl) && (
                <a
                  href={safeUrl(s.dataset.source.licenseUrl)}
                  target="_blank"
                  rel="noreferrer"
                >
                  Lizenz: {s.dataset.source.license ?? "Quelle prüfen"}
                </a>
              )}
              {baseline && (
                <p>
                  Basiswert: {baseline.value}; Revision {baseline.revisionNo},
                  Vintage {baseline.sourceVintage}.
                </p>
              )}
            </article>
          ))}
        </div>
      </details>
    </section>
  );
}
