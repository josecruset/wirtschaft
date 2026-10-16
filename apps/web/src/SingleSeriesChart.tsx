import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { init } from "echarts/core";
import { requestJson, safeUrl, type Series } from "./comparison";
interface Result {
  series: Series;
  observations: {
    periodStart: string;
    value: string | null;
    status: string;
    statusReason: string | null;
    retrievedAt: string | null;
    sourceUpdatedAt: string | null;
    publishedAt: string | null;
    sourceUrl: string | null;
  }[];
  nextCursor: string | null;
  warnings: string[];
}
export function SingleSeriesChart({
  series,
  from,
  to,
}: {
  series: Series;
  from: string;
  to: string;
}) {
  const target = useRef<HTMLDivElement>(null);
  const result = useQuery({
    queryKey: ["single-public", series.id, from, to],
    queryFn: ({ signal }) =>
      requestJson<Result>(
        `/series/${series.id}/observations?${new URLSearchParams({ from, to, limit: "2000" })}`,
        signal,
      ),
  });
  useEffect(() => {
    if (!target.current || !result.data) return;
    const chart = init(target.current, undefined, { renderer: "svg" });
    chart.setOption({
      animation: false,
      aria: { enabled: true },
      grid: { left: 95, right: 30, top: 30, bottom: 65 },
      tooltip: { trigger: "axis", renderMode: "richText" },
      xAxis: {
        type: "category",
        data: result.data.observations.map((o) =>
          o.periodStart.slice(0, series.frequency === "annual" ? 4 : 7),
        ),
      },
      yAxis: { type: "value", scale: true, name: series.unit },
      series: [
        {
          type: "line",
          name: series.indicator.name,
          showSymbol: false,
          connectNulls: false,
          data: result.data.observations.map((o) =>
            o.value === null ? null : Number(o.value),
          ),
          lineStyle: { color: "#0f766e", width: 3 },
        },
      ],
    });
    const observer = new ResizeObserver(() => chart.resize());
    observer.observe(target.current);
    return () => {
      observer.disconnect();
      chart.dispose();
    };
  }, [result.data, series]);
  return (
    <div>
      {result.isFetching && (
        <p role="status">Amtliche Werte werden geladen …</p>
      )}
      {result.error && <p role="alert">{result.error.message}</p>}
      {result.data && (
        <>
          <p>
            {series.region.name} · {series.unit} · Messwerte bis{" "}
            {series.lastAvailable?.slice(0, 7)}
          </p>
          <div
            className="chart"
            ref={target}
            role="img"
            aria-label={`${series.indicator.name} – ${series.region.name}`}
          />
          {result.data.nextCursor && (
            <p role="alert">
              Nicht alle Werte passen in diesen Zeitraum. Bitte verkleinern Sie
              das Zeitfenster.
            </p>
          )}
          <details>
            <summary>Werte und Quellenbelege anzeigen</summary>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Periode</th>
                    <th>Wert</th>
                    <th>Status / Hinweis</th>
                    <th>Quellaktualisierung</th>
                    <th>Abruf</th>
                  </tr>
                </thead>
                <tbody>
                  {result.data.observations.map((o) => (
                    <tr key={o.periodStart}>
                      <td>{o.periodStart}</td>
                      <td>{o.value ?? "Lücke"}</td>
                      <td>
                        {o.status} · {o.statusReason}
                      </td>
                      <td>{o.sourceUpdatedAt ?? "nicht angegeben"}</td>
                      <td>{o.retrievedAt ?? "nicht angegeben"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
          <p>{series.methodology}</p>
          {safeUrl(series.dataset.sourceUrl) && (
            <a
              href={safeUrl(series.dataset.sourceUrl)}
              target="_blank"
              rel="noreferrer"
            >
              {series.dataset.source.name} · Originalquelle
            </a>
          )}
        </>
      )}
    </div>
  );
}
