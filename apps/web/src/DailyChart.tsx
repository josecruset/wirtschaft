import { indicatorName, indicatorNote } from "./indicatorNotes";
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ComparisonChart, SeriesPlot } from "./ComparisonChart";
import { displayDate, safeUrl } from "./comparison";
import {
  chartDay,
  dailyCatalog,
  dailyObservations,
  dailyResult,
  dailySeries,
} from "./daily-chart";

const frequencyLabels: Record<string, string> = {
  daily: "Täglich",
  weekly: "Wöchentlich",
  monthly: "Monatlich",
  quarterly: "Vierteljährlich",
  annual: "Jährlich",
};
const adjustmentLabels: Record<string, string> = {
  unadjusted: "Nicht bereinigt",
  seasonally_adjusted: "Saisonbereinigt",
  calendar_adjusted: "Kalenderbereinigt",
};

function useChartDay() {
  const [day, setDay] = useState(chartDay);
  useEffect(() => {
    const update = () => setDay(chartDay());
    const timer = setInterval(update, 30_000);
    window.addEventListener("focus", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);
  return day;
}

export function DailyChart() {
  const day = useChartDay();
  const [details, setDetails] = useState(false);
  const catalog = useQuery({
    queryKey: ["daily-chart-catalog", day],
    queryFn: ({ signal }) => dailyCatalog(signal),
    retry: false,
  });
  const selected = dailySeries(catalog.data ?? [], day);
  const observations = useQuery({
    queryKey: ["daily-chart-observations", day, selected?.id],
    queryFn: ({ signal }) => dailyObservations(selected!, signal),
    enabled: selected !== null,
    retry: false,
  });
  useEffect(() => setDetails(false), [day, selected?.id]);
  const data = observations.data;
  const result = useMemo(() => (data ? dailyResult(data) : null), [data]);
  const measured = data?.observations.filter((o) => o.value !== null) ?? [];
  const latest = measured.at(-1);
  const error = catalog.isError || observations.isError;
  const loading = catalog.isPending || (selected && observations.isPending);
  const sourceUrl = data && safeUrl(data.series.dataset.sourceUrl);
  return (
    <section className="daily-chart" aria-labelledby="daily-chart-title">
      <div className="section-heading">
        <p className="eyebrow">Chart des Tages</p>
        <time className="badge" dateTime={day}>
          {displayDate(day)}
        </time>
      </div>
      <h2 id="daily-chart-title">
        {data && !error
          ? `${indicatorName(data.series.indicator)} · ${data.series.region.name}`
          : "Jeden Tag eine neue Perspektive"}
      </h2>
      <p className="muted">
        Täglich wechselnde Auswahl aus veröffentlichten Zeitreihen ·
        Tageswechsel um 00:00 Uhr (Europe/Madrid).
      </p>
      {error ? (
        <div role="status">
          <p>
            Der Chart des Tages ist derzeit nicht verfügbar. Sie können den
            Explorer weiter nutzen.
          </p>
          <button
            onClick={() => {
              if (catalog.isError) void catalog.refetch();
              else void observations.refetch();
            }}
          >
            Tageschart erneut laden
          </button>
        </div>
      ) : loading ? (
        <p role="status">Chart des Tages wird geladen …</p>
      ) : !selected ? (
        <p role="status">
          Noch keine veröffentlichten Zeitreihen mit mehreren Perioden für den
          Tageschart verfügbar.
        </p>
      ) : result && data && latest && measured.length >= 2 ? (
        <>
          <p>{indicatorNote(data.series.indicator)}</p>
          <div className="daily-chart-facts">
            <div>
              <span className="muted">
                Letzter verfügbarer Messwert · {displayDate(latest.periodStart)}
              </span>
              <p className="daily-chart-value">
                {latest.value} <span>{data.series.unit}</span>
              </p>
            </div>
            <p className="muted">
              Originalwerte ·{" "}
              {frequencyLabels[data.series.frequency] ?? data.series.frequency}{" "}
              ·{" "}
              {adjustmentLabels[data.series.seasonalAdjustment] ??
                data.series.seasonalAdjustment}
              {data.series.baseYear !== null &&
                ` · Basisjahr ${data.series.baseYear}`}
              <br />
              Gezeigte Perioden: {displayDate(
                result.periods[0]!.periodStart,
              )}{" "}
              bis {displayDate(result.periods.at(-1)!.periodStart)}
            </p>
          </div>
          <SeriesPlot
            result={result}
            label={`Chart des Tages: ${indicatorName(data.series.indicator)}, ${data.series.region.name}. Lücken bleiben unverbunden; Originalwerte und Quellen sind aufklappbar.`}
          />
          <p>
            {data.series.dataset.attribution}{" "}
            {sourceUrl && (
              <a href={sourceUrl} target="_blank" rel="noreferrer">
                Zur Datenquelle
              </a>
            )}
          </p>
          {result.warnings.map((warning) => (
            <p className="warning" key={warning}>
              {warning}
            </p>
          ))}
          <p className="muted">
            Die Tagesauswahl bezeichnet keinen neuen Datenstand. Fehlende Werte
            bleiben Lücken; die Grafik rundet nur zur Darstellung.
          </p>
          <button
            aria-expanded={details}
            aria-controls="daily-chart-details"
            onClick={() => setDetails(!details)}
          >
            {details
              ? "Originalwerte und Quellen schließen"
              : "Originalwerte und Quellen anzeigen"}
          </button>
          {details && (
            <div id="daily-chart-details">
              <ComparisonChart result={result} chartType="table" />
            </div>
          )}
          <a className="daily-chart-explore" href="#katalog">
            Eigene Reihen entdecken →
          </a>
        </>
      ) : (
        <p role="status">
          Für die heutige Auswahl liegen nicht genügend Messwerte vor. Weitere
          Zeitreihen finden Sie im Explorer.
        </p>
      )}
    </section>
  );
}
