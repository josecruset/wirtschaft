import { useEffect, useState } from "react";
import { isHealthResponse } from "@wirtschaft/contracts";
export function App() {
  const [status, setStatus] = useState("Verbindung wird geprüft …");
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    fetch("/api/v1/health", { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok || !isHealthResponse(await response.json()))
          throw new Error("Unavailable");
        if (active) setStatus("API und Datenbank sind bereit.");
      })
      .catch(() => {
        if (active) setStatus("API derzeit nicht erreichbar.");
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, []);
  return (
    <main>
      <p className="eyebrow">Wirtschaft · Projektstart</p>
      <h1>Wirtschafts- und Sozialdaten entdecken.</h1>
      <p>
        Hier entsteht ein Explorer für offizielle Statistiken und
        nachvollziehbare Vergleiche zwischen Regionen.
      </p>
      <section aria-labelledby="status-title">
        <h2 id="status-title">Systemstatus</h2>
        <p role="status">{status}</p>
        <p>
          Katalog, Zeitreihen und persönliche Dashboards folgen in weiteren
          Entwicklungsschritten.
        </p>
      </section>
    </main>
  );
}
