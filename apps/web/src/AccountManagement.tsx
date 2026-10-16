import { useState, type FormEvent } from "react";
const sections = [
  "account",
  "dashboards",
  "dashboard_revisions",
  "shares",
  "formulas",
  "formula_versions",
  "manifests",
];
export function AccountManagement({
  getCsrf,
  onClosed,
}: {
  getCsrf: () => string;
  onClosed: () => void;
}) {
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  async function exportData() {
    setBusy(true);
    setMessage("Der persönliche Export wird vorbereitet …");
    try {
      const result: Record<string, unknown[]> = {},
        budget = 64 * 1024 * 1024;
      let bytes = 0;
      for (const section of sections) {
        result[section] = [];
        let cursor: string | null = null,
          previous = "";
        for (let page = 0; page < 1000; page++) {
          const r = await fetch("/api/v1/auth/export-account", {
            method: "POST",
            credentials: "same-origin",
            cache: "no-store",
            headers: {
              "Content-Type": "application/json",
              "X-CSRF-Token": getCsrf(),
            },
            body: JSON.stringify({ section, ...(cursor ? { cursor } : {}) }),
          });
          if (!r.ok)
            throw Error(
              r.status === 429
                ? "Bitte warten Sie eine Minute und versuchen Sie den Export erneut."
                : r.status === 401
                  ? "Die Sitzung ist abgelaufen. Bitte erneut anmelden."
                  : "Der vollständige Export konnte nicht geladen werden.",
            );
          const text = await r.text();
          bytes += new TextEncoder().encode(text).length;
          if (bytes > budget)
            throw Error(
              "Der Gesamtexport überschreitet 64 MiB. Exportieren Sie große Diagramme einzeln und wenden Sie sich für den vollständigen Kontoexport an den Betreiber.",
            );
          const data = JSON.parse(text) as {
            items: unknown[];
            nextCursor: string | null;
          };
          if (!Array.isArray(data.items))
            throw Error("Ungültige Exportantwort.");
          result[section]!.push(...data.items);
          cursor = data.nextCursor;
          if (!cursor) break;
          if (cursor === previous || page === 999)
            throw Error("Der Export konnte nicht vollständig geladen werden.");
          previous = cursor;
        }
        setMessage(`Export: ${section} vollständig geladen …`);
      }
      const blob = new Blob(
        [
          JSON.stringify(
            {
              format: "wirtschaft-account-export-v1",
              exportedAt: new Date().toISOString(),
              data: result,
            },
            null,
            2,
          ),
        ],
        { type: "application/json" },
      );
      const url = URL.createObjectURL(blob),
        a = document.createElement("a");
      a.href = url;
      a.download = `wirtschaft-kontodaten-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setMessage(
        "Ihre Kontodaten wurden heruntergeladen. Die Datei enthält persönliche Inhalte; bewahren Sie sie privat auf.",
      );
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Export fehlgeschlagen.");
    } finally {
      setBusy(false);
    }
  }
  async function closeAccount(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget,
      data = new FormData(form);
    setBusy(true);
    setMessage("");
    try {
      const r = await fetch("/api/v1/auth/close-account", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": getCsrf(),
        },
        body: JSON.stringify({ password: String(data.get("password") ?? "") }),
      });
      form.reset();
      if (!r.ok)
        throw Error(
          r.status === 401
            ? "Passwort oder Sitzung ungültig. Das Konto wurde nicht geschlossen."
            : "Die Kontoschließung ist derzeit nicht möglich. Bitte erneut versuchen.",
        );
      setMessage(
        "Konto geschlossen. Anmeldung und alle Freigaben sind gesperrt. Der Löschantrag ist erfasst; dies bestätigt noch keine vollständige Datenlöschung.",
      );
      onClosed();
    } catch (e) {
      setMessage(
        e instanceof Error ? e.message : "Kontoschließung fehlgeschlagen.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-label="Kontodaten verwalten">
      <h3>Ihre Daten verwalten</h3>
      <p>
        Dashboards und Formeln bleiben zunächst privat. Löschen eines Dashboards
        gibt einen aktiven Platz frei; historische Belege werden dabei erhalten.
      </p>
      <button disabled={busy} onClick={() => void exportData()}>
        Kontodaten herunterladen
      </button>
      <details>
        <summary>Konto schließen und Löschung beantragen</summary>
        <p>
          Laden Sie Ihre Daten vorher herunter. Die Schließung sperrt sofort
          Anmeldung und auch vorhandene Freigabelinks. Persönliche Daten sind
          damit noch nicht gelöscht; der Betreiber bearbeitet den Löschantrag
          nach den Kontohinweisen.
        </p>
        <form onSubmit={(e) => void closeAccount(e)}>
          <label>
            Aktuelles Passwort
            <input
              name="password"
              type="password"
              required
              minLength={12}
              maxLength={128}
              autoComplete="current-password"
            />
          </label>
          <label>
            <input type="checkbox" required />
            Ich möchte mein Konto schließen und die Löschung beantragen.
          </label>
          <button type="submit" disabled={busy}>
            Konto schließen und Antrag erfassen
          </button>
        </form>
      </details>
      {message && <p role="status">{message}</p>}
    </section>
  );
}
