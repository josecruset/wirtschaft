import type { AnalysisRequest } from "./AnalysisChart";
import { useEffect, useState } from "react";
import type { components } from "@wirtschaft/contracts";
import { csrf } from "./Account";
import { ChartResult } from "./ChartResult";
import type { FormulaRequest } from "./Formulas";
import type { ChartConfiguration, ComparisonRequest } from "./comparison";
type Dashboard = components["schemas"]["DashboardDto"];
type Tile = components["schemas"]["DashboardTileInputDto"];
type Listing = components["schemas"]["DashboardListDto"];
type Shared = components["schemas"]["SharedDashboardDto"];
export async function dashboardRequest<T>(
  path: string,
  method = "GET",
  body?: object,
  version?: number,
): Promise<T> {
  const response = await fetch("/api/v1" + path, {
    method,
    credentials: "same-origin",
    cache: "no-store",
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(method === "GET" ? {} : { "X-CSRF-Token": csrf() }),
      ...(version ? { "If-Match": `"${version}"` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) {
    const problem = (await response.json().catch(() => null)) as {
      code?: string;
      detail?: string;
    } | null;
    if (response.status === 422 && problem?.detail)
      throw new Error(problem.detail);
    if (response.status === 400)
      throw new Error(
        "Eingaben prüfen: gültige Dezimalzahlen, verwendete Variablen und begrenzte Rechenschritte erforderlich.",
      );
    if (problem?.code === "storage_limit")
      throw new Error(
        "Speicherlimit erreicht. Revisionsbelege bleiben erhalten; prüfen Sie die Speicheranzeige.",
      );
    if (problem?.code === "stale_version")
      throw new Error(
        "Eine neuere Version liegt vor. Laden Sie sie vor dem erneuten Speichern. Ihre Änderungen bleiben hier erhalten.",
      );
    throw new Error(
      response.status === 409
        ? "Speicherkonflikt oder Speicherlimit. Laden Sie die aktuelle Version; Ihre Änderungen bleiben hier erhalten."
        : response.status === 401
          ? "Sitzung abgelaufen. Melden Sie sich erneut an."
          : response.status === 429
            ? `Bitte warten Sie ${response.headers.get("Retry-After") ?? "60"} Sekunden.`
            : response.status === 404
              ? "Dieser Inhalt ist nicht verfügbar."
              : "Aktion fehlgeschlagen. Bitte erneut versuchen.",
    );
  }
  return response.json() as Promise<T>;
}
function sharedGrant() {
  const fragment = new URLSearchParams(window.location.hash.slice(1));
  return fragment.has("share")
    ? { kind: "share" as const, value: fragment.get("share") ?? "" }
    : fragment.has("public")
      ? { kind: "public" as const, value: fragment.get("public") ?? "" }
      : { kind: null, value: "" };
}
export function SharedDashboard() {
  const [grant, setGrant] = useState(sharedGrant);
  const [doc, setDoc] = useState<Shared | null>(null),
    [message, setMessage] = useState("");
  useEffect(() => {
    const changed = () => {
      setDoc(null);
      setMessage("");
      setGrant(sharedGrant());
    };
    window.addEventListener("hashchange", changed);
    return () => window.removeEventListener("hashchange", changed);
  }, []);
  useEffect(() => {
    setDoc(null);
    setMessage("");
    if (!grant.kind) return;
    window.history.replaceState(
      null,
      "",
      window.location.pathname + window.location.search,
    );
    let alive = true;
    void dashboardRequest<Shared>(
      grant.kind === "share"
        ? "/shares/resolve"
        : "/public/dashboards/" + encodeURIComponent(grant.value),
      grant.kind === "share" ? "POST" : "GET",
      grant.kind === "share" ? { token: grant.value } : undefined,
    )
      .then((d) => {
        if (alive) setDoc(d);
      })
      .catch(() => {
        if (alive)
          setMessage(
            "Diese Freigabe ist nicht verfügbar oder wurde widerrufen.",
          );
      });
    return () => {
      alive = false;
    };
  }, [grant]);
  if (!grant.kind) return null;
  return (
    <section className="saved-dashboard" aria-label="Freigegebenes Dashboard">
      <h2>{doc?.title ?? "Freigegebenes Dashboard"}</h2>
      <p>
        Schreibgeschützte, fixierte Revision {doc?.revisionNo ?? "…"}. Aktuelle
        Datenrechte gelten weiterhin.
      </p>
      {message && <p role="alert">{message}</p>}
      {doc && (
        <>
          <p>{doc.description}</p>
          <div className="dashboard-grid">
            {doc.charts.map((t, i) => (
              <article
                key={i}
                style={{
                  gridColumn: `${t.layout.x + 1} / span ${t.layout.w}`,
                  gridRow: `${t.layout.y + 1} / span ${t.layout.h}`,
                }}
              >
                <h3>{t.title}</h3>
                {t.state === "available" && t.result ? (
                  <ChartResult
                    result={t.result}
                    chartType={t.chartType as "line" | "table"}
                  />
                ) : (
                  <p role="status">
                    Messwerte nicht verfügbar. Keine Ersatzberechnung.
                  </p>
                )}
              </article>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
function editableConfiguration(doc: Dashboard) {
  return {
    title: doc.title,
    description: doc.description,
    charts: doc.charts.map((t) => ({
      id: t.id,
      title: t.title,
      chartType: t.chartType,
      layout: t.layout,
      request: t.request,
      ...(t.manifestId ? { manifestId: t.manifestId } : {}),
    })),
  };
}
export function Dashboards({
  authenticated,
  candidate,
  onEdit,
  formulaCandidate,
  analysisCandidate,
  onEditAnalysis,
}: {
  authenticated: boolean;
  candidate: ComparisonRequest | null;
  formulaCandidate?: FormulaRequest | null;
  analysisCandidate?: AnalysisRequest | null;
  onEditAnalysis?: (r: AnalysisRequest) => void;
  onEdit: (config: ChartConfiguration) => void;
}) {
  const [list, setList] = useState<Listing | null>(null),
    [doc, setDoc] = useState<Dashboard | null>(null),
    [name, setName] = useState(""),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false),
    [link, setLink] = useState(""),
    [shares, setShares] = useState<components["schemas"]["SharesDto"]["items"]>(
      [],
    ),
    [revisions, setRevisions] = useState<
      components["schemas"]["DashboardRevisionsDto"]["items"]
    >([]),
    [historical, setHistorical] = useState(false),
    [replaceId, setReplaceId] = useState<string | null>(null);
  const [savedFingerprint, setSavedFingerprint] = useState("");
  const dirty =
    doc !== null &&
    JSON.stringify(editableConfiguration(doc)) !== savedFingerprint;
  const [days, setDays] = useState(7),
    [reviewed, setReviewed] = useState(false);
  async function refreshList() {
    setList(await dashboardRequest<Listing>("/dashboards"));
  }
  useEffect(() => {
    setDoc(null);
    setLink("");
    setList(null);
    setShares([]);
    if (authenticated)
      void refreshList().catch((e) => setMessage(String(e.message)));
  }, [authenticated]);
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setMessage("");
    try {
      await action();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Aktion fehlgeschlagen.");
    } finally {
      setBusy(false);
    }
  }
  async function open(id: string, revisionNo?: number) {
    const d = await dashboardRequest<Dashboard>(
      `/dashboards/${id}${revisionNo ? "/revisions/" + revisionNo : ""}`,
    );
    setDoc(d);
    setSavedFingerprint(JSON.stringify(editableConfiguration(d)));
    setHistorical(!!revisionNo);
    setReviewed(false);
    setReplaceId(null);
    setLink("");
    setShares(
      (
        await dashboardRequest<components["schemas"]["SharesDto"]>(
          `/dashboards/${id}/shares`,
        )
      ).items,
    );
    setRevisions(
      (
        await dashboardRequest<components["schemas"]["DashboardRevisionsDto"]>(
          `/dashboards/${id}/revisions`,
        )
      ).items,
    );
  }
  function updateTile(id: string, patch: Partial<Tile>) {
    setDoc((d) =>
      d
        ? {
            ...d,
            charts: d.charts.map((t) => (t.id === id ? { ...t, ...patch } : t)),
          }
        : d,
    );
    setReviewed(false);
  }
  if (!authenticated)
    return (
      <p className="muted">
        Persönliche Dashboards sind nach der Anmeldung verfügbar. Öffentliche
        Vergleiche bleiben frei zugänglich.
      </p>
    );
  return (
    <section className="saved-dashboard" aria-labelledby="dashboards-heading">
      <h2 id="dashboards-heading">Meine Dashboards</h2>
      {list && (
        <p role="status">
          Speicher: {list.usage.dashboards}/{list.usage.dashboardLimit} aktive
          Dashboards · {list.usage.archivedDashboards} archiviert (maximal{" "}
          {list.usage.dashboardHistoryLimit} insgesamt) · {list.usage.manifests}
          /{list.usage.manifestLimit} unveränderliche Datenmanifeste ·{" "}
          {(list.usage.manifestBytes / 1048576).toFixed(2)} MiB. Maximal 8 MiB
          je Manifest, 8 Diagramme und 50 Revisionen je Dashboard. Löschen gibt
          einen aktiven Dashboardplatz frei; unveränderliche Revisionsbelege und
          deren getrennte Grenzen bleiben erhalten.
        </p>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            const d = await dashboardRequest<Dashboard>("/dashboards", "POST", {
              title: name,
            });
            setName("");
            await refreshList();
            await open(d.id);
          });
        }}
      >
        <label>
          Neues Dashboard
          <input
            required
            maxLength={120}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <button disabled={busy || (list?.usage.dashboards ?? 0) >= 10}>
          Dashboard erstellen
        </button>
      </form>
      <div className="dashboard-list">
        {list?.items.map((d) => (
          <button
            key={d.id}
            disabled={busy}
            onClick={() => void run(() => open(d.id))}
          >
            {d.title} · Revision {d.revisionNo}
          </button>
        ))}
        <button disabled={busy} onClick={() => void run(refreshList)}>
          Dashboard-Liste neu laden
        </button>
      </div>
      {message && <p role="alert">{message}</p>}
      {doc && (
        <>
          <p>
            {historical
              ? "Historische, schreibgeschützte Revision"
              : "Bearbeitbare Konfiguration"}{" "}
            {doc.revisionNo} · Version {doc.version}. Gespeicherte Diagramme
            verwenden ausschließlich fixierte Messwerte.
          </p>
          <label>
            Dashboard-Titel
            <input
              disabled={historical || busy}
              maxLength={120}
              value={doc.title}
              onChange={(e) => {
                setDoc({ ...doc, title: e.target.value });
                setReviewed(false);
              }}
            />
          </label>
          <label>
            Beschreibung
            <textarea
              disabled={historical || busy}
              maxLength={1000}
              value={doc.description}
              onChange={(e) => {
                setDoc({ ...doc, description: e.target.value });
                setReviewed(false);
              }}
            />
          </label>
          <button disabled={busy} onClick={() => void run(() => open(doc.id))}>
            Aktuelle Version laden
          </button>
          <label>
            Historische Revision
            <select
              value={historical ? doc.revisionNo : ""}
              onChange={(e) =>
                void run(() =>
                  open(
                    doc.id,
                    e.target.value ? Number(e.target.value) : undefined,
                  ),
                )
              }
            >
              <option value="">Aktuelle Konfiguration</option>
              {revisions.map((r) => (
                <option key={r.revisionNo} value={r.revisionNo}>
                  Revision {r.revisionNo} · {r.title}
                </option>
              ))}
            </select>
          </label>
          <button
            disabled={
              busy || historical || !candidate || doc.charts.length >= 8
            }
            onClick={() => {
              if (candidate) {
                const t = {
                  id: crypto.randomUUID(),
                  title: `Diagramm ${doc.charts.length + 1}`,
                  chartType: "line" as const,
                  layout: { x: 0, y: doc.charts.length * 4, w: 12, h: 4 },
                  request: candidate,
                  state: "unavailable" as const,
                };
                setDoc({ ...doc, charts: [...doc.charts, t] });
                setReviewed(false);
              }
            }}
          >
            Aktuellen Vergleich als Diagramm hinzufügen
          </button>
          {replaceId && (
            <>
              <p>
                Geänderten Vergleich im Explorer berechnen und ausdrücklich
                übernehmen. Erst „Dashboard speichern“ erstellt einen neuen
                Datenbeleg.
              </p>
              <button
                disabled={!candidate || busy || historical}
                onClick={() => {
                  if (candidate) {
                    setDoc({
                      ...doc,
                      charts: doc.charts.map((t) =>
                        t.id === replaceId
                          ? {
                              id: t.id,
                              title: t.title,
                              layout: t.layout,
                              chartType: t.chartType,
                              request: candidate,
                              state: "unavailable",
                            }
                          : t,
                      ),
                    });
                    setReplaceId(null);
                    setReviewed(false);
                  }
                }}
              >
                Geänderten Vergleich übernehmen
              </button>
            </>
          )}
          <button
            disabled={
              historical || busy || !formulaCandidate || doc.charts.length >= 8
            }
            onClick={() => {
              if (!formulaCandidate) return;
              setDoc({
                ...doc,
                charts: [
                  ...doc.charts,
                  {
                    id: crypto.randomUUID(),
                    title: "Formeldiagramm",
                    chartType: "line",
                    layout: { x: 0, y: doc.charts.length * 4, w: 12, h: 4 },
                    request: formulaCandidate,
                    state: "unavailable",
                  },
                ],
              });
              setReviewed(false);
            }}
          >
            Berechnete Formel zum Dashboard hinzufügen
          </button>
          <button
            disabled={
              historical || busy || !analysisCandidate || doc.charts.length >= 8
            }
            onClick={() => {
              if (!analysisCandidate) return;
              setDoc((d) =>
                d
                  ? {
                      ...d,
                      charts: [
                        ...d.charts,
                        {
                          id: crypto.randomUUID(),
                          title: "Fachübergreifende Analyse",
                          chartType: "line",
                          layout: {
                            x: 0,
                            y: Math.min(100, d.charts.length * 4),
                            w: 12,
                            h: 4,
                          },
                          request: analysisCandidate,
                          state: "unavailable",
                        },
                      ],
                    }
                  : d,
              );
              setReviewed(false);
            }}
          >
            Analyse zum Dashboard hinzufügen
          </button>
          <div className="dashboard-grid">
            {doc.charts.map((t, i) => (
              <article
                key={t.id}
                style={{
                  gridColumn: `${t.layout.x + 1} / span ${t.layout.w}`,
                  gridRow: `${t.layout.y + 1} / span ${t.layout.h}`,
                }}
                aria-label={`Gespeichertes Diagramm ${i + 1}`}
              >
                <label>
                  Diagrammtitel {i + 1}
                  <input
                    maxLength={120}
                    disabled={historical || busy}
                    value={t.title}
                    onChange={(e) =>
                      updateTile(t.id, { title: e.target.value })
                    }
                  />
                </label>
                <div className="filters">
                  <label>
                    Ansicht Diagramm {i + 1}
                    <select
                      disabled={historical || busy}
                      value={t.chartType}
                      onChange={(e) =>
                        updateTile(t.id, {
                          chartType: e.target.value as "line" | "table",
                        })
                      }
                    >
                      <option value="line">Linie und Tabelle</option>
                      <option value="table">Tabelle</option>
                    </select>
                  </label>
                  {(["x", "y", "w", "h"] as const).map((k) => (
                    <label key={k}>
                      Layout {k} Diagramm {i + 1}
                      <input
                        disabled={historical || busy}
                        type="number"
                        min={k === "w" || k === "h" ? 1 : 0}
                        max={k === "y" ? 100 : 12}
                        value={t.layout[k]}
                        onChange={(e) =>
                          updateTile(t.id, {
                            layout: {
                              ...t.layout,
                              [k]: Number(e.target.value),
                            },
                          })
                        }
                      />
                    </label>
                  ))}
                </div>
                <button
                  disabled={
                    historical ||
                    busy ||
                    ("kind" in t.request && t.request.kind !== "analysis")
                  }
                  onClick={() => {
                    if ("kind" in t.request) {
                      if (t.request.kind === "analysis")
                        onEditAnalysis?.(t.request);
                      return;
                    }
                    onEdit({ ...t.request, chartType: t.chartType });
                    setReplaceId(t.id);
                  }}
                >
                  Vergleich Diagramm {i + 1} bearbeiten
                </button>
                {"kind" in t.request && t.request.kind === "analysis" && (
                  <button
                    disabled={historical || busy || !analysisCandidate}
                    onClick={() => {
                      if (!analysisCandidate) return;
                      const changed = { ...t, request: analysisCandidate };
                      delete changed.manifestId;
                      delete changed.result;
                      delete changed.checksum;
                      changed.state = "unavailable";
                      setDoc({
                        ...doc,
                        charts: doc.charts.map((old) =>
                          old.id === t.id ? changed : old,
                        ),
                      });
                      setReviewed(false);
                    }}
                  >
                    Neue Analyse in Diagramm {i + 1} übernehmen
                  </button>
                )}
                {"kind" in t.request && t.request.kind === "formula" && (
                  <button
                    disabled={historical || busy || !formulaCandidate}
                    onClick={() => {
                      if (!formulaCandidate) return;
                      const changed = { ...t, request: formulaCandidate };
                      delete changed.manifestId;
                      delete changed.result;
                      delete changed.checksum;
                      changed.state = "unavailable";
                      setDoc({
                        ...doc,
                        charts: doc.charts.map((old) =>
                          old.id === t.id ? changed : old,
                        ),
                      });
                      setReviewed(false);
                    }}
                  >
                    Berechnete Formel in Diagramm {i + 1} übernehmen
                  </button>
                )}
                <button
                  disabled={historical || busy}
                  onClick={() => {
                    setDoc({
                      ...doc,
                      charts: doc.charts.filter((old) => old.id !== t.id),
                    });
                    setReviewed(false);
                  }}
                >
                  Diagramm {i + 1} entfernen
                </button>
                {t.state === "available" && t.result ? (
                  <ChartResult
                    key={t.manifestId}
                    result={t.result}
                    chartType={t.chartType}
                    exportTarget={{
                      dashboardId: doc.id,
                      revisionNo: doc.revisionNo,
                      chartId: t.id,
                      disabled: dirty || busy,
                    }}
                  />
                ) : (
                  <p role="status">
                    Messwerte noch nicht gespeichert oder nicht verfügbar. Keine
                    Ersatzberechnung.
                  </p>
                )}
              </article>
            ))}
          </div>
          <button
            disabled={busy || historical}
            className="primary"
            onClick={() =>
              void run(async () => {
                await dashboardRequest<Dashboard>(
                  `/dashboards/${doc.id}`,
                  "PUT",
                  {
                    title: doc.title,
                    description: doc.description,
                    charts: doc.charts.map((t) => ({
                      id: t.id,
                      title: t.title,
                      chartType: t.chartType,
                      layout: t.layout,
                      request: t.request,
                      ...(t.manifestId ? { manifestId: t.manifestId } : {}),
                    })),
                  },
                  doc.version,
                );
                await refreshList();
                await open(doc.id);
                setMessage("Dashboard gespeichert.");
              })
            }
          >
            Dashboard speichern
          </button>
          <button
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await dashboardRequest(
                  `/dashboards/${doc.id}`,
                  "DELETE",
                  {},
                  doc.version,
                );
                setDoc(null);
                setLink("");
                await refreshList();
                setMessage(
                  "Dashboard gelöscht; Freigaben widerrufen. Revisionsbelege bleiben geschützt.",
                );
              })
            }
          >
            Dashboard löschen und Freigaben widerrufen
          </button>
          <fieldset>
            <legend>Revision {doc.revisionNo} freigeben</legend>
            <p>
              {dirty
                ? "Ungespeicherte Änderungen: vor der Freigabe speichern und erneut prüfen. "
                : ""}
              Speichern und prüfen Sie die angezeigte Revision vor der Freigabe.
              Links zeigen diese fixierte Version, keine späteren Änderungen.
              Private Kontodaten werden nicht geteilt.
            </p>
            <label>
              <input
                type="checkbox"
                disabled={dirty}
                checked={reviewed && !dirty}
                onChange={(e) => setReviewed(e.target.checked)}
              />
              Gespeicherte Revision geprüft und zur Freigabe ausgewählt
            </label>
            <label>
              Link gültig (Tage)
              <input
                type="number"
                min={1}
                max={30}
                value={days}
                onChange={(e) => setDays(Number(e.target.value))}
              />
            </label>
            <button
              disabled={busy || !reviewed || dirty}
              onClick={() =>
                void run(async () => {
                  const s = await dashboardRequest<
                    components["schemas"]["CreatedShareDto"]
                  >(
                    `/dashboards/${doc.id}/shares`,
                    "POST",
                    { revisionNo: doc.revisionNo, days },
                    doc.version,
                  );
                  await open(doc.id);
                  setLink(`${window.location.origin}/#share=${s.token}`);
                })
              }
            >
              Freigabelink erstellen
            </button>
            <button
              disabled={busy || !reviewed || dirty}
              onClick={() =>
                void run(async () => {
                  await dashboardRequest(
                    `/dashboards/${doc.id}/publication`,
                    "POST",
                    { revisionNo: doc.revisionNo, visibility: "public" },
                    doc.version,
                  );
                  await open(doc.id);
                  setLink(`${window.location.origin}/#public=${doc.id}`);
                })
              }
            >
              Revision öffentlich veröffentlichen
            </button>
            <button
              disabled={busy || doc.visibility !== "public"}
              onClick={() =>
                void run(async () => {
                  await dashboardRequest(
                    `/dashboards/${doc.id}/publication`,
                    "POST",
                    { revisionNo: doc.revisionNo, visibility: "private" },
                    doc.version,
                  );
                  await open(doc.id);
                })
              }
            >
              Öffentliche Freigabe zurückziehen
            </button>
            {link && (
              <label>
                Neuer Freigabelink (nur jetzt sichtbar)
                <input
                  type="password"
                  readOnly
                  value={link}
                  autoComplete="off"
                />
                <button
                  onClick={() =>
                    void navigator.clipboard
                      .writeText(link)
                      .then(() => setMessage("Freigabelink kopiert."))
                      .catch(() =>
                        setMessage(
                          "Kopieren nicht verfügbar. Markieren und kopieren Sie das maskierte Linkfeld.",
                        ),
                      )
                  }
                >
                  Freigabelink kopieren
                </button>
                <button onClick={() => setLink("")}>Link ausblenden</button>
              </label>
            )}
            <ul>
              {shares.map((s) => (
                <li key={s.id}>
                  Revision {s.revisionNo} · gültig bis {s.expiresAt} ·{" "}
                  {s.revokedAt ? (
                    "widerrufen"
                  ) : (
                    <button
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          await dashboardRequest(
                            `/dashboards/${doc.id}/shares/${s.id}`,
                            "DELETE",
                            {},
                            doc.version,
                          );
                          await open(doc.id);
                        })
                      }
                    >
                      Freigabe widerrufen
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </fieldset>
        </>
      )}
    </section>
  );
}
