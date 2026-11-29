import { DailyChart } from "./DailyChart";
import { indicatorName, indicatorNote } from "./indicatorNotes";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ComparisonChart } from "./ComparisonChart";
import { SingleSeriesChart } from "./SingleSeriesChart";
import { publicCatalog, categoryLabel } from "./publicCatalog";
import { requestJson, type Series, type Comparison } from "./comparison";

export const examples = [
  {
    id: "prices",
    title: "Preise & Kaufkraft",
    note: "Jährliche Verbraucherpreisinflation und Konsum. Nationale CPI-Definitionen unterscheiden sich vom harmonisierten HICP.",
    codes: ["WB:FP.CPI.TOTL.ZG", "WB:NE.CON.PRVT.PC.KD"],
  },
  {
    id: "labour",
    title: "Arbeitsmarkt",
    note: "Jährliche ILO-Modellschätzungen für den internationalen Vergleich. Die monatlichen Eurostat-/BLS-Originaldefinitionen finden Sie in der Detailansicht.",
    codes: ["WB:SL.UEM.TOTL.ZS", "WB:SL.EMP.TOTL.SP.ZS"],
  },
  {
    id: "growth",
    title: "Wachstum & Produktivität",
    note: "Reale Wachstumsraten und Produktivität. Kaufkraftbereinigte internationale Dollar und US-Dollar sind unterschiedliche Einheiten.",
    codes: ["WB:NY.GDP.MKTP.KD.ZG", "WB:SL.GDP.PCAP.EM.KD"],
  },
  {
    id: "population",
    title: "Demografischer Wandel",
    note: "Lebenserwartung und Geburtenziffer; Schätzungen, Erhebungsstände und Definitionen der Originalquellen beachten.",
    codes: ["WB:SP.DYN.TFRT.IN", "WB:SP.DYN.LE00.IN"],
  },
  {
    id: "housing",
    title: "Wohnen & Finanzierung",
    note: "Nominale Transaktionspreise und Wohnkostenüberlastung. Preisindex 2015=100 ist keine jährliche Preisänderung und kein Mietpreisindex.",
    codes: ["ESTAT:hpi-level", "ESTAT:housing-cost"],
  },
  {
    id: "energy",
    title: "Energie & Umwelt",
    note: "Anteile erneuerbarer Energie und Emissionen ohne Landnutzungsänderungen. Ältere letzte Messjahre bleiben sichtbar; keine Fortschreibung.",
    codes: ["WB:EG.FEC.RNEW.ZS", "WB:EN.GHG.ALL.PC.CE.AR5"],
  },
];
export function matchingIndicators(
  series: Series[],
  filters: {
    q: string;
    category: string;
    source: string;
    frequency: string;
    country: string;
  },
) {
  const map = new Map<string, Series[]>();
  for (const s of series) {
    if (
      filters.category &&
      categoryLabel(s.indicator.category) !== filters.category
    )
      continue;
    if (filters.source && s.dataset.source.name !== filters.source) continue;
    if (filters.frequency && s.frequency !== filters.frequency) continue;
    if (filters.country && s.region.code !== filters.country) continue;
    const haystack = [
      indicatorName(s.indicator),
      indicatorNote(s.indicator),
      s.indicator.code,
      s.indicator.definition,
      s.region.name,
      s.region.code,
      s.dataset.source.name,
    ]
      .join(" ")
      .toLocaleLowerCase("de");
    if (!haystack.includes(filters.q.trim().toLocaleLowerCase("de"))) continue;
    map.set(s.indicator.code, [...(map.get(s.indicator.code) ?? []), s]);
  }
  return [...map.values()].sort((a, b) =>
    a[0]!.indicator.name.localeCompare(b[0]!.indicator.name, "de"),
  );
}
function MetricChart({
  series,
  code,
  countries,
  from,
  to,
}: {
  series: Series[];
  code: string;
  countries: string[];
  from: string;
  to: string;
}) {
  const chosen = series.filter(
    (s) => s.indicator.code === code && countries.includes(s.region.code),
  );
  const data = useQuery({
    queryKey: ["public-chart", chosen.map((s) => s.id).join(","), from, to],
    enabled: chosen.length >= 2,
    queryFn: ({ signal }) =>
      requestJson<Comparison>("/analysis/compare", signal, {
        series: chosen.map((s) => ({ seriesId: s.id })),
        from,
        to,
        mode: "level",
      }),
  });
  return (
    <section className="public-metric">
      <div className="section-heading">
        <h2>
          {series.find((s) => s.indicator.code === code)
            ? indicatorName(
                series.find((s) => s.indicator.code === code)!.indicator,
              )
            : code}
        </h2>
        <span className="muted">{chosen[0]?.unit}</span>
      </div>
      {chosen.length === 0 && (
        <p role="status">
          Für diese Auswahl liegen keine Länderreihen vor. Wählen Sie andere
          Länder oder Gebiete.
        </p>
      )}
      {chosen.length === 1 && (
        <SingleSeriesChart series={chosen[0]!} from={from} to={to} />
      )}
      {data.isFetching && <p role="status">Amtliche Werte werden geladen …</p>}
      {data.error && <p role="alert">{data.error.message}</p>}
      {data.data && !data.isFetching && (
        <ComparisonChart result={data.data} chartType="line" compact />
      )}
    </section>
  );
}
export function PublicPortal() {
  const catalog = useQuery({
    queryKey: ["public-complete-catalog"],
    queryFn: ({ signal }) => publicCatalog(signal),
    staleTime: 300000,
  });
  const series = catalog.data ?? [];
  const initialDashboard =
    examples.find(
      (e) =>
        e.id === new URLSearchParams(window.location.search).get("dashboard"),
    )?.id ?? "growth";
  const [dashboard, setDashboard] = useState(initialDashboard),
    [custom, setCustom] = useState<string | null>(null);
  const [countries, setCountries] = useState(
    initialDashboard === "labour" ? ["DE", "ES", "US"] : ["DE", "ES"],
  );
  const [from, setFrom] = useState("2016-01-01"),
    [to, setTo] = useState("2026-01-01");
  const [q, setQ] = useState(""),
    [category, setCategory] = useState(""),
    [source, setSource] = useState(""),
    [frequency, setFrequency] = useState(""),
    [country, setCountry] = useState("");
  const matches = useMemo(
    () =>
      matchingIndicators(series, { q, category, source, frequency, country }),
    [series, q, category, source, frequency, country],
  );
  const selected = examples.find((e) => e.id === dashboard)!;
  const areas = [
    ...new Map(series.map((s) => [s.region.code, s.region])).values(),
  ].sort((a, b) => a.name.localeCompare(b.name, "de"));
  const codes = custom ? [custom] : selected.codes;
  const definitions = new Set(series.map((s) => s.indicator.code)).size;
  return (
    <main className="public-portal">
      <header className="masthead">
        <a className="brand" href="/">
          Wirtschaft<span>Wirtschaft · Gesellschaft · Offizielle Daten</span>
        </a>
        <nav>
          <a href="#katalog">Datenkatalog</a>
          <a href="/explorer">Eigene Analyse</a>
          <a href="/explorer#konto">Konto</a>
          <a href="/personal">Mein Datenbereich</a>
        </nav>
      </header>
      <div className="intro">
        <p className="eyebrow">Originalquellen. Freie Vergleiche.</p>
        <h1>Die Welt in Zahlen verstehen.</h1>
        <p>
          Entdecken Sie amtliche Zeitreihen, vergleichen Sie Länder und
          verändern Sie den Zeitraum. Quellen und Methoden stehen direkt bei den
          Diagrammen.
        </p>
      </div>
      <DailyChart />
      <div className="catalog-stats" aria-label="Tatsächlicher Datenbestand">
        <div>
          <strong>{definitions || "…"}</strong>Kennzahlendefinitionen
        </div>
        <div>
          <strong>{series.length || "…"}</strong>Länder- und Gebietsreihen
        </div>
        <div>
          <strong>
            {new Set(series.map((s) => s.dataset.source.id)).size || "…"}
          </strong>
          Statistikquellen
        </div>
      </div>
      <nav className="dashboard-tabs" aria-label="Beispieldashboards">
        {examples.map((e) => (
          <button
            key={e.id}
            className={!custom && dashboard === e.id ? "primary" : ""}
            aria-pressed={!custom && dashboard === e.id}
            onClick={() => {
              setDashboard(e.id);
              window.history.replaceState(null, "", `/?dashboard=${e.id}`);
              setCountries(
                e.id === "labour" ? ["DE", "ES", "US"] : ["DE", "ES"],
              );
              setCustom(null);
              setFrom("2016-01-01");
              setTo("2026-01-01");
            }}
          >
            {e.title}
          </button>
        ))}
      </nav>
      <section id="public-chart-start" className="public-controls">
        <div>
          <p className="eyebrow">
            {custom ? "Eigene Kennzahl" : "Beispieldashboard"}
          </p>
          <h2>
            {custom
              ? series.find((s) => s.indicator.code === custom)?.indicator.name
              : selected.title}
          </h2>
          <p>
            {custom
              ? "Originalwerte im Ländervergleich; Einheiten, verfügbare Jahre und Quellenhinweise beachten."
              : selected.note}
          </p>
        </div>
        <div>
          <fieldset>
            <legend>Länder vergleichen</legend>
            {[
              ...new Set([
                "DE",
                "ES",
                "US",
                "FR",
                "IT",
                "NL",
                "PL",
                "GB",
                "CA",
                "JP",
                ...areas.map((a) => a.code),
              ]),
            ]
              .filter((c) => areas.some((a) => a.code === c))
              .map((c) => (
                <label key={c}>
                  <input
                    type="checkbox"
                    checked={countries.includes(c)}
                    disabled={
                      (!countries.includes(c) && countries.length >= 8) ||
                      !series.some(
                        (s) =>
                          codes.includes(s.indicator.code) &&
                          s.region.code === c,
                      )
                    }
                    onChange={(e) =>
                      setCountries((old) =>
                        e.target.checked
                          ? [...old, c]
                          : old.filter((v) => v !== c),
                      )
                    }
                  />
                  {(
                    {
                      DE: "Deutschland",
                      ES: "Spanien",
                      US: "USA",
                      FR: "Frankreich",
                      IT: "Italien",
                      NL: "Niederlande",
                      PL: "Polen",
                      GB: "Großbritannien",
                      CA: "Kanada",
                      JP: "Japan",
                    } as Record<string, string>
                  )[c] ?? areas.find((a) => a.code === c)?.name}
                </label>
              ))}
          </fieldset>
          <div className="filters">
            <label>
              Von (inklusive)
              <input
                type="date"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
              />
            </label>
            <label>
              Bis (exklusive)
              <input
                type="date"
                value={to}
                onChange={(e) => setTo(e.target.value)}
              />
            </label>
          </div>
          <small>
            Pro Diagramm maximal zehn Jahre; längere Historien im Katalog
            verfügbar.
          </small>
        </div>
      </section>
      {!!series.length &&
        codes.map((code) => (
          <MetricChart
            key={code}
            series={series}
            code={code}
            countries={countries}
            from={from}
            to={to}
          />
        ))}
      {dashboard === "labour" && !custom && (
        <p>
          <a href="/pilot">
            Monatlicher Arbeitsmarkt DE/ES/USA mit EU-/US-Methodenhinweis →
          </a>
        </p>
      )}
      <section id="katalog" className="public-catalog">
        <div className="section-heading">
          <div>
            <p className="eyebrow">Selbst entdecken</p>
            <h2>Der Datenkatalog</h2>
          </div>
          {catalog.isSuccess && (
            <span role="status">
              {matches.length} Kennzahlendefinitionen gefunden
            </span>
          )}
        </div>
        {catalog.isPending && <p role="status">Datenkatalog wird geladen …</p>}
        {catalog.isError && (
          <div>
            <p role="alert">Der Datenkatalog konnte nicht geladen werden.</p>
            <button
              disabled={catalog.isFetching}
              onClick={() => void catalog.refetch()}
            >
              Katalog erneut laden
            </button>
          </div>
        )}
        {catalog.isSuccess && (
          <>
            <div className="catalog-filter-grid">
              <label>
                Kennzahl suchen
                <input
                  type="search"
                  value={q}
                  maxLength={200}
                  placeholder="z. B. Schulden, Wohnen, Lebenserwartung"
                  onChange={(e) => setQ(e.target.value)}
                />
              </label>
              <label>
                Thema
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                >
                  <option value="">Alle Themen</option>
                  {[
                    ...new Set(
                      series.map((s) => categoryLabel(s.indicator.category)),
                    ),
                  ]
                    .sort()
                    .map((t) => (
                      <option key={t}>{t}</option>
                    ))}
                </select>
              </label>
              <label>
                Quelle
                <select
                  value={source}
                  onChange={(e) => setSource(e.target.value)}
                >
                  <option value="">Alle Quellen</option>
                  {[...new Set(series.map((s) => s.dataset.source.name))]
                    .sort()
                    .map((t) => (
                      <option key={t}>{t}</option>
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
                  <option value="annual">Jährlich</option>
                  <option value="monthly">Monatlich</option>
                </select>
              </label>
              <label>
                Verfügbar für
                <select
                  value={country}
                  onChange={(e) => setCountry(e.target.value)}
                >
                  <option value="">Alle Länder und Gebiete</option>
                  {areas.map((a) => (
                    <option key={a.code} value={a.code}>
                      {a.name} ({a.code})
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="indicator-grid">
              {matches.map((group) => {
                const s = group[0]!;
                return (
                  <article key={s.indicator.code} className="indicator-card">
                    <p className="eyebrow">
                      {categoryLabel(s.indicator.category)}
                    </p>
                    <h3>{indicatorName(s.indicator)}</h3>
                    <p>
                      {s.unit} ·{" "}
                      {s.frequency === "annual" ? "jährlich" : "monatlich"}
                    </p>
                    <p className="muted">
                      {s.dataset.source.name}
                      <br />
                      {group.length} Gebiete · Messwerte bis{" "}
                      {group
                        .map((r) => r.lastAvailable ?? "")
                        .sort()
                        .at(-1)
                        ?.slice(0, 7) || "unbekannt"}
                    </p>
                    <button
                      onClick={() => {
                        setCustom(s.indicator.code);
                        const available = [...group]
                          .sort((a, b) =>
                            String(b.lastAvailable ?? "").localeCompare(
                              String(a.lastAvailable ?? ""),
                            ),
                          )
                          .filter(
                            (r) =>
                              r.lastAvailable &&
                              r.lastAvailable >= "2016-01-01",
                          )
                          .map((s) => s.region.code);
                        setCountries(
                          ["DE", "ES", ...available]
                            .filter(
                              (c, i, all) =>
                                available.includes(c) && all.indexOf(c) === i,
                            )
                            .slice(0, 2),
                        );
                        setFrom(
                          s.frequency === "monthly"
                            ? "2017-01-01"
                            : "2016-01-01",
                        );
                        setTo(
                          s.frequency === "monthly"
                            ? "2026-10-01"
                            : "2026-01-01",
                        );
                        document
                          .getElementById("public-chart-start")
                          ?.scrollIntoView({ behavior: "smooth" });
                      }}
                    >
                      Diagramm anzeigen
                    </button>
                    {" · "}
                    <a
                      href={`/explorer?indicator=${encodeURIComponent(s.indicator.id)}`}
                    >
                      Freie Analyse →
                    </a>
                    <details>
                      <summary>Definition, Quelle und Datenabdeckung</summary>
                      <p>{indicatorNote(s.indicator)}</p>
                      <p className="muted">
                        Deutsche Erläuterung: Wirtschaft. Amtliche
                        Originaldefinition: {s.indicator.definition}
                      </p>
                      <p>{s.methodology}</p>
                      <ul>
                        {group.map((r) => (
                          <li key={r.id}>
                            {r.region.name}:{" "}
                            {r.firstAvailable?.slice(0, 4) ?? "?"}–
                            {r.lastAvailable?.slice(0, 4) ?? "?"}
                          </li>
                        ))}
                      </ul>
                      <p>
                        Abruf:{" "}
                        {s.dataset.lastImportedAt
                          ? new Date(s.dataset.lastImportedAt).toLocaleString(
                              "de-DE",
                            )
                          : "nicht angegeben"}
                      </p>
                      <a
                        href={
                          s.dataset.sourceUrl ?? s.dataset.source.url ?? "#"
                        }
                        target="_blank"
                        rel="noreferrer"
                      >
                        Originalquelle
                      </a>
                      {" · "}
                      <a
                        href={s.dataset.licenseUrl ?? "#"}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Nutzungsbedingungen
                      </a>
                    </details>
                  </article>
                );
              })}
            </div>
            {!matches.length &&
              (series.length ? (
                <div>
                  <p>Keine Kennzahl für diese Filter.</p>
                  <button
                    onClick={() => {
                      setQ("");
                      setCategory("");
                      setSource("");
                      setFrequency("");
                      setCountry("");
                    }}
                  >
                    Filter zurücksetzen
                  </button>
                </div>
              ) : (
                <p>Derzeit sind keine Kennzahlen veröffentlicht.</p>
              ))}
          </>
        )}
      </section>
      <footer>
        <p>
          Amtliche Originalquellen; deutsche Bezeichnungen und Darstellung durch
          Wirtschaft. Beobachtungen können revidiert werden. Lücken bleiben
          Lücken. Korrelation ist keine Kausalität.
        </p>
        <a href="/explorer">
          Freier Explorer, Doppelachsen, Scatterplots und eigene Dashboards →
        </a>
        <p>
          <a href="https://politik.cruset.com">Politik</a>
        </p>
        <p>
          Autor: José Cruset{" "}
          <a href="https://www.linkedin.com/in/josecruset/">LinkedIn</a>{" "}
          <a href="https://x.com/josecruset">X</a>{" "}
          <a href="https://github.com/josecruset/wirtschaft">GitHub-Repo</a>
        </p>
      </footer>
    </main>
  );
}
