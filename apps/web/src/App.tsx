import { PrivateStatistics } from "./PrivateStatistics";
import { CrossExplorer } from "./CrossExplorer";
import { PilotDashboard } from "./PilotDashboard";
import { PublicPortal } from "./PublicPortal";
import type { AnalysisRequest } from "./AnalysisChart";
import { CorrelationPanel } from "./CorrelationPanel";
import { Formulas, type FormulaRequest } from "./Formulas";
import { useEffect, useState } from "react";
import {
  QueryClient,
  QueryClientProvider,
  useInfiniteQuery,
  useQuery,
} from "@tanstack/react-query";
import type { Indicator, Region } from "@wirtschaft/contracts";
import { Dashboards, SharedDashboard } from "./Dashboards";
import { Account } from "./Account";
import { ComparisonChart } from "./ComparisonChart";
import {
  ApiError,
  comparisonRequest,
  initialConfiguration,
  requestJson,
  seriesLabel,
  type ChartConfiguration,
  type Comparison,
  type ComparisonRequest,
  type Series,
} from "./comparison";
const createClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        refetchOnWindowFocus: false,
        staleTime: 0,
        gcTime: 0,
      },
      mutations: { retry: false },
    },
  });
function useDebounced(value: string) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), 300);
    return () => clearTimeout(timer);
  }, [value]);
  return debounced;
}
function useCatalog<T>(path: string, filters: Record<string, string>) {
  return useInfiniteQuery({
    queryKey: [path, filters],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ signal, pageParam }) => {
      const params = new URLSearchParams({
        limit: "50",
        ...Object.fromEntries(Object.entries(filters).filter(([, v]) => v)),
      });
      if (pageParam) params.set("cursor", pageParam);
      return requestJson<{ items: T[]; nextCursor: string | null }>(
        `${path}?${params}`,
        signal,
      );
    },
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
}
export function App() {
  const [client] = useState(createClient);
  return (
    <QueryClientProvider client={client}>
      {window.location.pathname === "/" &&
      !/^#(?:verify|reset)=/.test(window.location.hash) ? (
        <PublicPortal />
      ) : window.location.pathname === "/personal" ? (
        <PrivateStatistics />
      ) : window.location.pathname === "/pilot" ? (
        <PilotDashboard />
      ) : (
        <Explorer />
      )}
    </QueryClientProvider>
  );
}
export function Explorer() {
  const [workflow, setWorkflow] = useState("comparison");
  const [analysisCandidate, setAnalysisCandidate] =
    useState<AnalysisRequest | null>(null);
  const [analysisEdit, setAnalysisEdit] = useState<AnalysisRequest | null>(
    null,
  );
  const [userId, setUserId] = useState<string | null>(null);
  const [config, setConfig] =
    useState<ChartConfiguration>(initialConfiguration);
  const [submitted, setSubmitted] = useState<ComparisonRequest | null>(null);
  const [selected, setSelected] = useState<Record<string, Series>>({});
  const [indicatorSearch, setIndicatorSearch] = useState("");
  const [regionSearch, setRegionSearch] = useState("");
  const [indicatorId, setIndicatorId] = useState(
    new URLSearchParams(window.location.search).get("indicator") ?? "",
  );
  const [regionId, setRegionId] = useState("");
  const [frequency, setFrequency] = useState("");
  const [unit, setUnit] = useState("");
  const indicators = useCatalog<Indicator>("/indicators", {
    q: useDebounced(indicatorSearch),
  });
  const regions = useCatalog<Region>("/regions", {
    q: useDebounced(regionSearch),
  });
  const series = useCatalog<Series>("/series", {
    indicatorId,
    regionId,
    frequency,
    unit: useDebounced(unit),
  });
  const comparison = useQuery({
    queryKey: ["compare", submitted],
    enabled: submitted !== null,
    queryFn: ({ signal }) =>
      requestJson<Comparison>("/analysis/compare", signal, submitted!),
  });
  const update = (patch: Partial<ChartConfiguration>) => {
    setAnalysisEdit(null);
    setAnalysisCandidate(null);
    setConfig((c) => ({ ...c, ...patch }));
    setSubmitted(null);
  };
  const remove = (id: string) =>
    update({ series: config.series.filter((s) => s.seriesId !== id) });
  const catalogError = indicators.error ?? regions.error ?? series.error;
  const noCatalog =
    series.isSuccess && series.data.pages.every((p) => !p.items.length);
  return (
    <main>
      <header className="masthead">
        <a href="/" className="brand">
          Wirtschaft<span>Öffentliche Statistik · Explorer</span>
        </a>
        <a href="/pilot" className="badge">
          Monatliche Detailansichten →
        </a>
      </header>
      <Account onUserChange={setUserId} />
      <SharedDashboard />
      <div className="intro">
        <p className="eyebrow">Selbst wählen. Nachvollziehbar vergleichen.</p>
        <h1>Wirtschafts- und Sozialdaten entdecken.</h1>
        <p>
          Kombinieren Sie offizielle Kennzahlen, Regionen und Zeiträume. Jede
          Reihe behält ihre Definition, Quelle und Revision.
        </p>
      </div>
      <div
        className={
          workflow === "analysis" ? "workspace cross-workspace" : "workspace"
        }
      >
        <section className="catalog" aria-labelledby="catalog-title">
          <div className="section-heading">
            <h2 id="catalog-title">1 · Reihen entdecken</h2>
            <span className="muted">Nur veröffentlichte Daten</span>
          </div>
          <div className="filters">
            <label>
              Kennzahl suchen
              <input
                type="search"
                maxLength={200}
                value={indicatorSearch}
                onChange={(e) => setIndicatorSearch(e.target.value)}
                placeholder="Name oder Code"
              />
            </label>
            <label>
              Region suchen
              <input
                type="search"
                maxLength={200}
                value={regionSearch}
                onChange={(e) => setRegionSearch(e.target.value)}
                placeholder="Name oder Code"
              />
            </label>
            <label>
              Kennzahl
              <select
                value={indicatorId}
                onChange={(e) => setIndicatorId(e.target.value)}
              >
                <option value="">Alle Kennzahlen</option>
                {indicators.data?.pages
                  .flatMap((p) => p.items)
                  .map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.name}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              Region
              <select
                value={regionId}
                onChange={(e) => setRegionId(e.target.value)}
              >
                <option value="">Alle Regionen</option>
                {regions.data?.pages
                  .flatMap((p) => p.items)
                  .map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name} ({r.code})
                    </option>
                  ))}
              </select>
            </label>
            <label>
              Frequenz
              <select
                value={frequency}
                onChange={(e) => setFrequency(e.target.value)}
              >
                <option value="">Alle Frequenzen</option>
                {[
                  ["daily", "Täglich"],
                  ["weekly", "Wöchentlich"],
                  ["monthly", "Monatlich"],
                  ["quarterly", "Quartalsweise"],
                  ["annual", "Jährlich"],
                ].map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Einheit
              <input
                value={unit}
                maxLength={200}
                onChange={(e) => setUnit(e.target.value)}
                placeholder="z. B. index"
              />
            </label>
          </div>
          {indicators.hasNextPage && (
            <button
              disabled={indicators.isFetchingNextPage}
              onClick={() => indicators.fetchNextPage()}
            >
              Weitere Kennzahlen laden
            </button>
          )}
          {regions.hasNextPage && (
            <button
              disabled={regions.isFetchingNextPage}
              onClick={() => regions.fetchNextPage()}
            >
              Weitere Regionen laden
            </button>
          )}
          {catalogError && (
            <div role="alert">
              <p>
                {catalogError instanceof ApiError
                  ? catalogError.message
                  : "Katalog derzeit nicht erreichbar. Bitte erneut laden."}
              </p>
              <button
                onClick={() => {
                  void indicators.refetch();
                  void regions.refetch();
                  void series.refetch();
                }}
              >
                Katalog erneut laden
              </button>
            </div>
          )}
          {series.isFetching && <p role="status">Reihen werden geladen …</p>}
          {noCatalog && (
            <p role="status">
              Keine veröffentlichten Reihen für diese Auswahl. Prüfen Sie die
              Filter. Bei einem neuen System müssen offizielle Daten zunächst
              durch einen berechtigten Betreiber importiert und nach
              Quellenprüfung ausdrücklich veröffentlicht werden.
            </p>
          )}
          <ul className="series-list">
            {series.data?.pages
              .flatMap((p) => p.items)
              .map((s) => (
                <li key={s.id}>
                  <label>
                    <input
                      type="checkbox"
                      checked={config.series.some((i) => i.seriesId === s.id)}
                      disabled={
                        !config.series.some((i) => i.seriesId === s.id) &&
                        config.series.length >= 8
                      }
                      onChange={(e) => {
                        if (e.target.checked) {
                          setSelected((old) => ({ ...old, [s.id]: s }));
                          update({
                            series: [...config.series, { seriesId: s.id }],
                          });
                        } else remove(s.id);
                      }}
                    />
                    <span>
                      <strong>{seriesLabel(s)}</strong>
                      <small>
                        {s.unit} · Basis {s.baseYear ?? "unbekannt"} ·{" "}
                        {s.frequency} · {s.seasonalAdjustment}
                      </small>
                    </span>
                  </label>
                </li>
              ))}
          </ul>
          {series.hasNextPage && (
            <button
              disabled={series.isFetchingNextPage}
              onClick={() => series.fetchNextPage()}
            >
              Weitere Reihen laden
            </button>
          )}
        </section>
        <section className="configuration" aria-labelledby="config-title">
          <h2 id="config-title">2 · Vergleich konfigurieren</h2>
          <p>
            {workflow === "comparison"
              ? "Wählen Sie 2 bis 8 Reihen. Gleiche Definition, Methodik, Einheit, Frequenz, Zeitzone und Bereinigung sind erforderlich."
              : "Kombinieren Sie 2 bis 8 Messreihen oder eigene Formelversionen. Einheiten, Kalender und Aussagegrenzen werden je Analysemodus geprüft."}
          </p>
          {workflow === "comparison" && (
            <ol className="selected-series">
              {config.series.map((s, i) => (
                <li key={s.seriesId}>
                  <span>
                    {selected[s.seriesId]
                      ? seriesLabel(selected[s.seriesId]!)
                      : s.seriesId}
                  </span>
                  <button
                    aria-label={`Reihe ${i + 1} entfernen`}
                    onClick={() => remove(s.seriesId)}
                  >
                    Entfernen
                  </button>
                  <details>
                    <summary>Exakte Revision wählen (optional)</summary>
                    <label>
                      Revision für Reihe {i + 1}
                      <input
                        type="number"
                        min={1}
                        max={2147483647}
                        disabled={!!config.asOf}
                        value={s.revisionNo ?? ""}
                        onChange={(e) =>
                          update({
                            series: config.series.map((old, index) =>
                              index !== i
                                ? old
                                : {
                                    seriesId: old.seriesId,
                                    ...(e.target.value
                                      ? { revisionNo: Number(e.target.value) }
                                      : {}),
                                  },
                            ),
                          })
                        }
                      />
                    </label>
                    <label>
                      Vintage für Reihe {i + 1}
                      <input
                        maxLength={200}
                        disabled={!!config.asOf}
                        value={s.sourceVintage ?? ""}
                        onChange={(e) =>
                          update({
                            series: config.series.map((old, index) =>
                              index !== i
                                ? old
                                : {
                                    seriesId: old.seriesId,
                                    ...(e.target.value
                                      ? { sourceVintage: e.target.value }
                                      : {}),
                                  },
                            ),
                          })
                        }
                      />
                    </label>
                  </details>
                </li>
              ))}
            </ol>
          )}
          <label>
            Arbeitsweise
            <select
              value={workflow}
              onChange={(e) => {
                setWorkflow(e.target.value);
                setSubmitted(null);
                setAnalysisCandidate(null);
              }}
            >
              <option value="comparison">
                Konservativer Vergleich · gleiche Kennzahl
              </option>
              <option value="analysis">
                Fachübergreifende Analyse · frei kombinieren
              </option>
            </select>
          </label>
          {workflow === "analysis" ? (
            <CrossExplorer
              key={String(userId)}
              selected={config.series}
              metadata={Object.fromEntries(
                [
                  ...(series.data?.pages.flatMap((p) => p.items) ?? []),
                  ...Object.values(selected),
                ].map((s) => [s.id, s]),
              )}
              from={config.from}
              to={config.to}
              authenticated={userId !== null}
              onCandidate={setAnalysisCandidate}
              edit={analysisEdit}
              onRemoveMeasurement={remove}
            />
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setSubmitted(comparisonRequest(config));
              }}
            >
              <div className="filters">
                <label>
                  Von (inklusive)
                  <input
                    required
                    type="date"
                    value={config.from}
                    onChange={(e) => update({ from: e.target.value })}
                  />
                </label>
                <label>
                  Bis (exklusive)
                  <input
                    required
                    type="date"
                    min={config.from}
                    value={config.to}
                    onChange={(e) => update({ to: e.target.value })}
                  />
                </label>
              </div>
              <label>
                Darstellung
                <select
                  value={config.mode ?? "level"}
                  onChange={(e) => {
                    const rest = { ...config };
                    delete rest.basePeriod;
                    setConfig({
                      ...rest,
                      mode: e.target.value as "level" | "index",
                      ...(e.target.value === "index"
                        ? { basePeriod: config.from }
                        : {}),
                    });
                    setSubmitted(null);
                  }}
                >
                  <option value="level">
                    Originalniveau (gleiche Einheit und Indexbasis)
                  </option>
                  <option value="index">
                    Gemeinsame Indexbasis = 100 (berechnet)
                  </option>
                </select>
              </label>
              {config.mode === "index" && (
                <label>
                  Basisperiodenbeginn
                  <input
                    required
                    type="date"
                    min={config.from}
                    max={config.to}
                    value={config.basePeriod ?? ""}
                    onChange={(e) => update({ basePeriod: e.target.value })}
                  />
                </label>
              )}
              <label>
                Datenstand asOf (UTC oder Offset, optional)
                <input
                  value={config.asOf ?? ""}
                  maxLength={35}
                  placeholder="2026-10-14T12:00:00Z"
                  onChange={(e) =>
                    update({
                      asOf: e.target.value || undefined,
                      series: config.series.map((s) => ({
                        seriesId: s.seriesId,
                      })),
                    })
                  }
                />
              </label>
              <p className="muted">
                Leer: letzte bekannte Revision. Datenstand bezeichnet die
                Aufnahme in dieses System, nicht das amtliche Veröffentlichungs-
                oder Commitdatum. Ein Zeitstempel allein fixiert keinen
                reproduzierbaren Vergleich.
              </p>
              <label>
                Ansicht
                <select
                  value={config.chartType}
                  onChange={(e) => {
                    const chartType = e.currentTarget.value as "line" | "table";
                    setConfig((c) => ({ ...c, chartType }));
                  }}
                >
                  <option value="line">Liniendiagramm und Tabelle</option>
                  <option value="table">Nur Tabelle</option>
                </select>
              </label>
              <button
                className="primary"
                disabled={config.series.length < 2 || comparison.isFetching}
                type="submit"
              >
                {comparison.isFetching
                  ? "Vergleich wird berechnet …"
                  : "Vergleich anzeigen"}
              </button>
            </form>
          )}
        </section>
      </div>
      {comparison.error && submitted && (
        <p role="alert">
          {comparison.error instanceof ApiError
            ? comparison.error.message
            : "Vergleich derzeit nicht erreichbar. Bitte erneut versuchen."}
        </p>
      )}
      {comparison.isFetching && (
        <p role="status">
          Öffentliche Daten und Vergleichsregeln werden geprüft …
        </p>
      )}
      {workflow === "comparison" &&
        (comparison.data && submitted ? (
          <ComparisonChart
            key={JSON.stringify(submitted)}
            result={comparison.data}
            chartType={config.chartType}
          />
        ) : (
          !comparison.isFetching && (
            <section className="empty-chart">
              <h2>Ihr Vergleich beginnt mit der Auswahl</h2>
              <p>
                Fügen Sie mindestens zwei veröffentlichte Reihen hinzu. Die API
                prüft ihre Vergleichbarkeit; fehlende Werte bleiben sichtbar.
              </p>
            </section>
          )
        ))}
      {comparison.data && submitted && (
        <CorrelationPanel
          key={"correlation:" + JSON.stringify(submitted)}
          request={submitted}
        />
      )}
      <PersonalWorkspace
        key={userId ?? "anonymous"}
        authenticated={userId !== null}
        series={series.data?.pages.flatMap((p) => p.items) ?? []}
        from={config.from}
        to={config.to}
        candidate={comparison.data && submitted ? submitted : null}
        analysisCandidate={analysisCandidate}
        onEditAnalysis={(r) => {
          setWorkflow("analysis");
          setConfig((c) => ({
            ...c,
            series: r.inputs.flatMap((i) =>
              "seriesId" in i
                ? [
                    {
                      seriesId: i.seriesId,
                      ...(i.revisionNo ? { revisionNo: i.revisionNo } : {}),
                      ...(i.sourceVintage
                        ? { sourceVintage: i.sourceVintage }
                        : {}),
                    },
                  ]
                : [],
            ),
          }));
          setAnalysisEdit(r);
          setAnalysisCandidate(null);
        }}
        onEdit={(c) => {
          setConfig(c);
          setSubmitted(null);
        }}
      />
      <footer>
        Keine Anmeldung erforderlich. Vergleiche werden nicht auf dem Server
        gespeichert. Quelle und Methodik sind Teil jedes Ergebnisses.
      </footer>
    </main>
  );
}

function PersonalWorkspace({
  authenticated,
  series,
  from,
  to,
  candidate,
  onEdit,
  analysisCandidate,
  onEditAnalysis,
}: {
  authenticated: boolean;
  series: Series[];
  from: string;
  to: string;
  candidate: ComparisonRequest | null;
  analysisCandidate: AnalysisRequest | null;
  onEditAnalysis: (r: AnalysisRequest) => void;
  onEdit: (c: ChartConfiguration) => void;
}) {
  const [formulaCandidate, setFormulaCandidate] =
    useState<FormulaRequest | null>(null);
  return (
    <>
      <Formulas
        authenticated={authenticated}
        series={series}
        from={from}
        to={to}
        onCandidate={setFormulaCandidate}
      />
      <Dashboards
        authenticated={authenticated}
        candidate={candidate}
        formulaCandidate={formulaCandidate}
        analysisCandidate={analysisCandidate}
        onEditAnalysis={onEditAnalysis}
        onEdit={onEdit}
      />
    </>
  );
}
