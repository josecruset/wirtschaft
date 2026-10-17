import { useEffect, useRef, useState } from "react";
import { init, use } from "echarts/core";
import { LineChart } from "echarts/charts";
import {
  AriaComponent,
  GridComponent,
  LegendComponent,
  TooltipComponent,
} from "echarts/components";
import { SVGRenderer } from "echarts/renderers";
import type { components } from "@wirtschaft/contracts";
import { Account } from "./Account";
import "./private-statistics.css";
use([
  LineChart,
  AriaComponent,
  GridComponent,
  LegendComponent,
  TooltipComponent,
  SVGRenderer,
]);
type Bundle = components["schemas"]["PrivateStatisticsDto"];
type Series = Bundle["series"][number];
const groups = [
  ["climate", "Geschäftsklima, Lage und Erwartungen"],
  ["sectors", "Geschäftsklima nach Wirtschaftsbereichen"],
  ["employment", "Beschäftigungsbarometer"],
  ["exports", "Exporterwartungen"],
];
const colors = ["#0f766e", "#b45309", "#4338ca", "#be185d"];
function IfoChart({
  series,
  from,
  to,
}: {
  series: Series[];
  from: string;
  to: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!ref.current) return;
    const months = [
      ...new Set(
        series.flatMap((s) =>
          s.data
            .filter((p) => p.month >= from && p.month <= to)
            .map((p) => p.month),
        ),
      ),
    ].sort();
    const chart = init(ref.current, undefined, { renderer: "svg" });
    chart.setOption({
      animation: false,
      color: colors,
      aria: { enabled: true },
      grid: { left: 60, right: 25, top: 30, bottom: 100 },
      tooltip: { trigger: "axis", renderMode: "richText", confine: true },
      legend: { bottom: 0, type: "scroll" },
      xAxis: { type: "category", boundaryGap: false, data: months },
      yAxis: { type: "value", scale: true },
      series: series.map((s, i) => {
        const values = new Map(s.data.map((p) => [p.month, p.value]));
        return {
          name: s.name,
          type: "line",
          connectNulls: false,
          showSymbol: months.length < 80,
          lineStyle: { width: 2, type: i % 2 ? "dashed" : "solid" },
          data: months.map((m) =>
            values.has(m) ? Number(values.get(m)) : null,
          ),
        };
      }),
    });
    const resize = () => chart.resize();
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(resize);
    observer?.observe(ref.current);
    window.addEventListener("resize", resize);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", resize);
      chart.dispose();
    };
  }, [series, from, to]);
  return (
    <div
      ref={ref}
      className="private-chart"
      role="img"
      aria-label={`ifo Zeitreihen: ${series.map((s) => s.name).join(", ")}; ${from} bis ${to}. Originalwerte in der Tabelle darunter.`}
    />
  );
}
export function PrivateStatistics() {
  const [userId, setUserId] = useState<string | null>(null);
  return (
    <div className="private-page">
      <header className="masthead">
        <a href="/">Wirtschaft</a>
        <nav>
          <a href="/explorer">Explorer</a>
          <a href="#konto">Mein Konto</a>
        </nav>
      </header>
      <main>
        <p className="eyebrow">PERSÖNLICHER DATENBEREICH</p>
        <h1>Meine Konjunkturindikatoren</h1>
        <p>Private ifo-Diagramme für das freigeschaltete persönliche Konto.</p>
        <Account onUserChange={setUserId} />
        {userId ? (
          <PrivateContent key={userId} userId={userId} />
        ) : (
          <p role="status">
            Bitte mit Deinem bestätigten Konto anmelden, um die persönlichen
            Reihen zu sehen.
          </p>
        )}
      </main>
    </div>
  );
}
function PrivateContent({ userId }: { userId: string }) {
  const [data, setData] = useState<Bundle | null>(null);
  const [message, setMessage] = useState("Private Daten werden geladen …");
  const [from, setFrom] = useState("2020-01"),
    [to, setTo] = useState("2026-09");
  useEffect(() => {
    let disposed = false,
      active: AbortController | undefined;
    const load = async () => {
      active?.abort();
      const controller = new AbortController();
      active = controller;
      if (document.visibilityState === "hidden") {
        setData(null);
        return;
      }
      try {
        const r = await fetch("/api/v1/private/statistics", {
          credentials: "same-origin",
          cache: "no-store",
          signal: controller.signal,
        });
        if (disposed || controller.signal.aborted) return;
        if (!r.ok) {
          setData(null);
          setMessage(
            r.status === 404
              ? "Für dieses Konto sind keine privaten Daten freigeschaltet."
              : r.status === 401
                ? "Deine Sitzung ist abgelaufen. Bitte erneut anmelden."
                : "Private Daten sind vorübergehend nicht erreichbar.",
          );
          return;
        }
        const bundle = (await r.json()) as Bundle;
        if (disposed || controller.signal.aborted) return;
        setData(bundle);
        setTo((v) => (v > bundle.fileVintage ? bundle.fileVintage : v));
      } catch {
        if (!disposed && !controller.signal.aborted) {
          setData(null);
          setMessage("Private Daten sind vorübergehend nicht erreichbar.");
        }
      }
    };
    const clear = () => {
      active?.abort();
      setData(null);
    };
    const visibility = () => {
      if (document.visibilityState === "hidden") clear();
      else void load();
    };
    void load();
    const timer = window.setInterval(() => void load(), 60000);
    window.addEventListener("focus", visibility);
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", clear);
    return () => {
      disposed = true;
      active?.abort();
      window.clearInterval(timer);
      window.removeEventListener("focus", visibility);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", clear);
    };
  }, [userId]);
  if (!data) return <p role="status">{message}</p>;
  const validRange = from <= to;
  return (
    <section aria-label="Private ifo-Daten">
      <div className="private-notice">
        <strong>Nur für Dich · ifo Institut, München</strong>
        <p>
          {data.series.length} Reihen ·{" "}
          {data.series
            .reduce((n, s) => n + s.data.length, 0)
            .toLocaleString("de-DE")}{" "}
          Monatswerte · Datenstand {data.fileVintage} · abgerufen{" "}
          {new Date(data.retrievedAt).toLocaleDateString("de-DE")}.
        </p>
        <p>
          {data.purpose} Keine automatische Aktualisierung dieses geprüften
          Datenstands.
        </p>
      </div>
      <div className="private-controls">
        <label>
          Von{" "}
          <input
            type="month"
            min="1991-01"
            max={data.fileVintage}
            value={from}
            onChange={(e) => setFrom(e.target.value || "2020-01")}
          />
        </label>
        <label>
          Bis{" "}
          <input
            type="month"
            min="1991-01"
            max={data.fileVintage}
            value={to}
            onChange={(e) => setTo(e.target.value || data.fileVintage)}
          />
        </label>
        <button
          onClick={() => {
            setFrom("1991-01");
            setTo(data.fileVintage);
          }}
        >
          Gesamter Zeitraum
        </button>
      </div>
      {!validRange && <p role="alert">„Von“ muss vor „Bis“ liegen.</p>}
      <p>
        Alle neun Monatsreihen sind laut Kopfzeilen der ifo-Originaldateien
        saisonbereinigt. Indizes (2015 = 100) und Salden in Prozentpunkten
        werden getrennt dargestellt. Lücken werden nicht aufgefüllt.
        Originalwerte bleiben unverändert; die Diagramme verwenden Zahlen nur
        für die Darstellung. Es handelt sich um Umfrageindikatoren, keine
        gemessenen Produktionswachstumsraten.
      </p>
      {groups.map(([id, title]) => {
        const series = data.series.filter((s) => s.group === id);
        return (
          <section className="private-panel" key={id}>
            <h2>{title}</h2>
            <p>{series[0]?.unit} · Deutschland · monatlich · saisonbereinigt</p>
            {validRange && <IfoChart series={series} from={from} to={to} />}
            <div className="private-latest">
              {series.map((s) => {
                const p = s.data.at(-1);
                return (
                  <p key={s.name}>
                    <strong>{s.name}</strong>
                    <br />
                    <span>
                      {Number(p?.value).toLocaleString("de-DE", {
                        maximumFractionDigits: 2,
                      })}
                    </span>{" "}
                    <small>({p?.month})</small>
                  </p>
                );
              })}
            </div>
            <details>
              <summary>Originalwerte und Quellen ansehen</summary>
              {series.map((s) => (
                <div key={s.name}>
                  <h3>{s.name}</h3>
                  <p>
                    Quelle:{" "}
                    <a href={s.source} target="_blank" rel="noreferrer">
                      ifo Originaldatei
                    </a>{" "}
                    · Blatt „{s.sheet}“ · Spalte {s.column}. Verfügbar{" "}
                    {s.data[0]?.month} bis {s.data.at(-1)?.month}.
                  </p>
                  <div className="private-table">
                    <table>
                      <thead>
                        <tr>
                          <th>Monat</th>
                          <th>{s.unit} · Originalwert</th>
                        </tr>
                      </thead>
                      <tbody>
                        {s.data
                          .filter(
                            (p) =>
                              validRange && p.month >= from && p.month <= to,
                          )
                          .map((p) => (
                            <tr key={p.month}>
                              <td>{p.month}</td>
                              <td>{p.value}</td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}
            </details>
          </section>
        );
      })}
      <section className="private-panel">
        <h2>Vorgemerkte PMI-Reihen · gesperrt</h2>
        <p>
          Die Importplätze sind vorbereitet. Messwerte wurden noch nicht
          importiert; die Bezugs- und Speicherberechtigung fehlt. Es erfolgt
          weder ein automatischer Abruf noch eine Freischaltung.
        </p>
        <ul>
          {data.blocked.map((s) => (
            <li key={s.name}>
              <strong>{s.name}</strong> · {s.provider} · gesperrt ·{" "}
              <a href={s.source} target="_blank" rel="noreferrer">
                Anbieter
              </a>
            </li>
          ))}
        </ul>
        <p>
          PMIs sind Diffusionsindizes mit der Schwelle 50. ISM und S&amp;P
          verwenden eigene Methoden; Flash- und endgültige Werte dürfen nicht
          vermischt werden.
        </p>
      </section>
      <details>
        <summary>Quellenbelege dieses Datenstands</summary>
        <ul>
          {data.sources.map((s) => (
            <li key={s.file}>
              <a href={s.url} target="_blank" rel="noreferrer">
                {s.file}
              </a>
              <br />
              <code>SHA-256: {s.sha256}</code>
            </li>
          ))}
        </ul>
        <p>
          Geschützter Importbeleg: <code>{data.snapshotSha256}</code>
        </p>
        <p>
          Die Dateiausgabe bezeichnet den Datenstand. Ein gesondertes
          Veröffentlichungsdatum wurde nicht aus dem Dateinamen abgeleitet.
        </p>
      </details>
    </section>
  );
}
