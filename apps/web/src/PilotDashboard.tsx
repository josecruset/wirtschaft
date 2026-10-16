import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ComparisonChart } from "./ComparisonChart";
import {
  AnalysisChart,
  type AnalysisRequest,
  type AnalysisResult,
} from "./AnalysisChart";
import {
  requestJson,
  type Series,
  type Comparison,
  type ComparisonRequest,
} from "./comparison";

export type PilotView =
  "hicp" | "unemployment" | "fertility" | "population" | "scatter";
const views: { id: PilotView; title: string; note: string }[] = [
  {
    id: "hicp",
    title: "Preisindex · DE / ES",
    note: "HICP-Gesamtindex, 2025 = 100 · unbereinigt. Indexniveau, keine Inflationsrate; nationale Warenkörbe unterscheiden sich.",
  },
  {
    id: "unemployment",
    title: "Arbeitslosigkeit · DE / ES / USA",
    note: "Saisonbereinigte Monatswerte. Links: Eurostat, DE/ES, 15–74 Jahre; rechts: BLS CPS U-3, USA, 16+. Definitionen und Schätzverfahren unterscheiden sich. Nur erkundender Vergleich; getrennte Skalen beachten. USA: Oktober 2025 fehlt wegen des Regierungsstillstands; Januar 2026 ist nach neuen Bevölkerungskontrollen revidiert.",
  },
  {
    id: "fertility",
    title: "Fertilität · DE / ES",
    note: "Kinder je Frau · jährliche zusammengefasste Geburtenziffer, keine tatsächliche Kinderzahl eines Geburtsjahrgangs. Deutschland 2024: Eurostat 1,36; ältere Destatis-Mitteilung 1,35. Ursache dieser Abweichung nicht geklärt.",
  },
  {
    id: "population",
    title: "Bevölkerung · DE / ES",
    note: "Personen am 1. Januar des Bezugsjahres. Stichtagsbestand, keine Jahresdurchschnittsbevölkerung; Zensusrevisionen und Definitionsbrüche beachten.",
  },
  {
    id: "scatter",
    title: "Preisindex × Arbeitslosigkeit",
    note: "HICP-Index gegen unbereinigte Arbeitslosenquote desselben Landes und Monats. Keine Saisonbereinigungs-Mischung, keine Interpolation. Trend und Saisonalität können Zusammenhänge erzeugen. Korrelation ist keine Kausalität.",
  },
];

export function pilotRequest(
  series: Series[],
  view: PilotView,
  from: string,
  to: string,
  region: "DE" | "ES",
):
  | { kind: "comparison"; body: ComparisonRequest }
  | { kind: "analysis"; body: AnalysisRequest } {
  const pick = (dataset: string, country: string) => {
    const s = series.find(
      (s) => s.dataset.externalCode === dataset && s.region.code === country,
    );
    if (!s)
      throw new Error(
        "Die benötigte amtliche Reihe ist noch nicht freigegeben. Bitte im Explorer den Katalog prüfen.",
      );
    return s.id;
  };
  if (view === "unemployment" || view === "scatter") {
    const ids =
      view === "scatter"
        ? [pick("prc_hicp_minr", region), pick("une_rt_m_nsa", region)]
        : [
            pick("une_rt_m", "DE"),
            pick("une_rt_m", "ES"),
            pick("LNS14000000", "US"),
          ];
    return {
      kind: "analysis",
      body: {
        kind: "analysis",
        inputs: ids.map((seriesId, i) => ({
          seriesId,
          axis: view === "unemployment" && i === 2 ? "right" : "left",
          aggregation: "none",
        })),
        mode: view === "scatter" ? "scatter" : "dual-axis",
        from,
        to,
        alignment: { policy: "exact", frequency: "monthly" },
        normalization: { method: "none" },
        x: 0,
        y: view === "scatter" ? 1 : 2,
        lag: 0,
        correlate: view === "scatter",
      },
    };
  }
  const dataset =
    view === "hicp"
      ? "prc_hicp_minr"
      : view === "fertility"
        ? "demo_find"
        : "demo_pjan";
  return {
    kind: "comparison",
    body: {
      series: ["DE", "ES"].map((r) => ({ seriesId: pick(dataset, r) })),
      from,
      to,
      mode: "level",
    },
  };
}

export function PilotDashboard() {
  const [view, setView] = useState<PilotView>("hicp");
  const [region, setRegion] = useState<"DE" | "ES">("DE");
  const [monthly, setMonthly] = useState({
    from: "2024-01-01",
    to: "2026-10-01",
  });
  const [annual, setAnnual] = useState({
    from: "2020-01-01",
    to: "2026-01-01",
  });
  const yearly = view === "population" || view === "fertility";
  const range = yearly ? annual : monthly;
  const setRange = yearly ? setAnnual : setMonthly;
  const catalog = useQuery({
    queryKey: ["pilot-catalog"],
    queryFn: ({ signal }) =>
      requestJson<{ items: Series[]; nextCursor: string | null }>(
        "/series?limit=100",
        signal,
      ),
  });
  const result = useQuery({
    queryKey: ["pilot", view, region, range, catalog.data],
    enabled: !!catalog.data,
    queryFn: async ({ signal }) => {
      const request = pilotRequest(
        catalog.data!.items,
        view,
        range.from,
        range.to,
        region,
      );
      if (request.kind === "comparison")
        return {
          kind: "comparison" as const,
          data: await requestJson<Comparison>(
            "/analysis/compare",
            signal,
            request.body,
          ),
        };
      return {
        kind: "analysis" as const,
        data: await requestJson<AnalysisResult>(
          "/analysis/explore",
          signal,
          request.body,
        ),
      };
    },
  });
  const selected = views.find((v) => v.id === view)!;
  const imported = catalog.data?.items
    .map((s) => s.dataset.lastImportedAt)
    .filter((v): v is string => !!v)
    .sort()
    .at(-1);
  return (
    <main className="pilot">
      <header className="masthead">
        <a href="/pilot" className="brand">
          Wirtschaft<span>Amtliche Daten · Pilot-Dashboard</span>
        </a>
        <a href="/">Freien Explorer öffnen →</a>
      </header>
      <div className="intro">
        <p className="eyebrow">Deutschland · Spanien · USA</p>
        <h1>Reale Daten. Selbst entdecken.</h1>
        <p>
          Fertige Ansichten mit Originalwerten von Eurostat und dem U.S. Bureau
          of Labor Statistics. Wählen Sie ein Thema und verändern Sie den
          Zeitraum.
        </p>
        <p className="muted">
          Datenabruf:{" "}
          {imported
            ? new Date(imported).toLocaleString("de-DE", {
                timeZone: "Europe/Madrid",
              }) + " (Europe/Madrid)"
            : "wird geprüft …"}
          . Aufgenommener Quellenstand; kein automatischer Live-Feed.
          Quellaktualisierung und Messwertrevisionen stehen in den Tabellen.
        </p>
      </div>
      <nav className="pilot-topics" aria-label="Pilot-Themen">
        {views.map((v) => (
          <button
            key={v.id}
            className={view === v.id ? "primary" : ""}
            aria-pressed={view === v.id}
            onClick={() => setView(v.id)}
          >
            {v.title}
          </button>
        ))}
      </nav>
      <section className="pilot-controls" aria-label="Pilot konfigurieren">
        <div>
          <h2>{selected.title}</h2>
          <p>{selected.note}</p>
        </div>
        <div className="filters">
          <label>
            Von (inklusive)
            <input
              type="date"
              value={range.from}
              onChange={(e) => setRange({ ...range, from: e.target.value })}
            />
          </label>
          <label>
            Bis (exklusive)
            <input
              type="date"
              value={range.to}
              onChange={(e) => setRange({ ...range, to: e.target.value })}
            />
          </label>
          {view === "scatter" && (
            <label>
              Land für Quervergleich
              <select
                value={region}
                onChange={(e) => setRegion(e.target.value as "DE" | "ES")}
              >
                <option value="DE">Deutschland</option>
                <option value="ES">Spanien</option>
              </select>
            </label>
          )}
          <button
            onClick={() =>
              setRange(
                yearly
                  ? { from: "2020-01-01", to: "2026-01-01" }
                  : { from: "2024-01-01", to: "2026-10-01" },
              )
            }
          >
            Zeitraum zurücksetzen
          </button>
        </div>
      </section>
      {yearly && (
        <p className="muted">
          Jahreswerte: Fertilität bis 2024, Bevölkerung bis 2025 importiert.
          Spätere Jahre bleiben als Datenlücke sichtbar.
        </p>
      )}
      {(catalog.isFetching || result.isFetching) && (
        <p role="status">Amtliche Messwerte und Quellen werden geladen …</p>
      )}
      {(catalog.error || result.error) && (
        <section role="alert">
          <p>{(catalog.error ?? result.error)?.message}</p>
          <button
            onClick={() => {
              void catalog.refetch();
              void result.refetch();
            }}
          >
            Erneut versuchen
          </button>
        </section>
      )}
      {result.data &&
        !result.isFetching &&
        (result.data.kind === "comparison" ? (
          <ComparisonChart
            key={JSON.stringify([view, range])}
            result={result.data.data}
            chartType="line"
          />
        ) : (
          <AnalysisChart
            key={JSON.stringify([view, range, region])}
            result={result.data.data}
          />
        ))}
      <footer>
        <p>
          Originalwerte bleiben erhalten. Lücken werden nicht durch Null
          ersetzt. Diagramme und deutsche Erläuterungen: Wirtschaft; Eurostat
          und BLS verantworten diese Darstellung nicht. US-Daten stammen direkt
          von BLS.
        </p>
        <a href="/">
          Weitere Reihen, eigene Vergleiche und Analysen im Explorer →
        </a>
      </footer>
    </main>
  );
}
