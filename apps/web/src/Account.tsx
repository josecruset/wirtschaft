import { AccountManagement } from "./AccountManagement";
import { useEffect, useState, type FormEvent } from "react";
type User = {
  id: string;
  username: string;
  email: string;
  emailVerified: boolean;
  expiresAt: string;
};
type Mode =
  | "login"
  | "register"
  | "request-verification"
  | "request-password-reset"
  | "verify-email"
  | "reset-password";
function isUser(value: unknown): value is User {
  if (!value || typeof value !== "object") return false;
  const u = value as Partial<User>;
  return (
    typeof u.id === "string" &&
    typeof u.username === "string" &&
    typeof u.email === "string" &&
    u.emailVerified === true &&
    typeof u.expiresAt === "string"
  );
}
export function csrf() {
  return (
    document.cookie
      .split(";")
      .map((s) => s.trim())
      .find((s) => /^(?:__Host-)?wirtschaft_csrf=/.test(s))
      ?.split("=")[1] ?? ""
  );
}
export function Account({
  onUserChange,
}: { onUserChange?: (userId: string | null) => void } = {}) {
  const [user, setUser] = useState<User | null>(null);
  useEffect(() => {
    onUserChange?.(user?.id ?? null);
  }, [user, onUserChange]);
  const [mode, setMode] = useState<Mode>("login");
  const [token, setToken] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    // One-time secrets remain in a fragment only until the form captures them.
    const fragment = new URLSearchParams(window.location.hash.slice(1));
    if (window.location.hash === "#konto") setExpanded(true);
    const kind = fragment.has("verify")
      ? "verify"
      : fragment.has("reset")
        ? "reset"
        : null;
    if (kind) {
      const value = fragment.get(kind) ?? "";
      window.history.replaceState(
        null,
        "",
        window.location.pathname + window.location.search,
      );
      if (/^[A-Za-z0-9_-]{43}$/.test(value)) {
        setExpanded(true);
        setToken(value);
        setMode(kind === "verify" ? "verify-email" : "reset-password");
      } else
        setMessage("Dieser Link ist ungültig. Fordern Sie einen neuen an.");
    }
    let alive = true;
    void fetch("/api/v1/users/me", {
      credentials: "same-origin",
      cache: "no-store",
    })
      .then(async (r) => {
        if (r.ok) {
          const data: unknown = await r.json();
          if (alive && isUser(data)) {
            setUser(data);
            setExpanded(true);
          }
        }
      })
      .catch(() => {
        /* Statistics continue independently when account service is unavailable. */
      });
    return () => {
      alive = false;
    };
  }, []);
  async function action(path: string, body: object, protectedAction = false) {
    setBusy(true);
    setMessage("");
    try {
      const r = await fetch("/api/v1/auth/" + path, {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: {
          "Content-Type": "application/json",
          ...(protectedAction ? { "X-CSRF-Token": csrf() } : {}),
        },
        body: JSON.stringify(body),
      });
      if (!r.ok) {
        if (r.status === 401 && protectedAction) setUser(null);
        setMessage(
          r.status === 429
            ? `Zu viele Versuche. Bitte warten Sie ${r.headers.get("Retry-After") ?? "60"} Sekunden.`
            : r.status >= 500
              ? "Kontodienst derzeit nicht verfügbar. Bitte versuchen Sie es später erneut. Ihre Eingaben bleiben erhalten."
              : r.status === 401
                ? "Anmeldung fehlgeschlagen. Prüfen Sie Ihre Zugangsdaten und bestätigen Sie Ihre E-Mail."
                : r.status === 400 && path === "register"
                  ? "Prüfen Sie Ihre Registrierung: Benutzername mit 3–40 Buchstaben, Ziffern, Unterstrich oder Bindestrich, gültige E-Mail und Passwort mit 12–128 Zeichen."
                  : "Aktion fehlgeschlagen. Prüfen Sie Ihre Eingaben oder fordern Sie einen neuen Link an.",
        );
        return false;
      }
      if (path === "login" || path === "refresh") {
        const data: unknown = await r.json();
        if (isUser(data)) setUser(data);
      } else if (path === "logout" || path === "revoke") {
        setUser(null);
        setMessage("Sie sind abgemeldet.");
      } else if (path === "verify-email") {
        setToken("");
        setMode("login");
        setMessage("E-Mail bestätigt. Sie können sich jetzt anmelden.");
      } else if (path === "reset-password") {
        setToken("");
        setUser(null);
        setMode("login");
        setMessage("Passwort geändert. Melden Sie sich erneut an.");
      } else
        setMessage(
          "Anfrage angenommen. Falls die Voraussetzungen erfüllt sind, senden wir Ihnen einen Link. Prüfen Sie auch Ihren Spam-Ordner. Falls nach einigen Minuten nichts ankommt, können Sie über E-Mail erneut bestätigen bzw. Passwort vergessen einen neuen Link anfordern.",
        );
      return true;
    } catch {
      setMessage(
        "Kontodienst derzeit nicht erreichbar. Bitte erneut versuchen. Ihre Eingaben bleiben erhalten.",
      );
      return false;
    } finally {
      setBusy(false);
    }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget,
      values = new FormData(form);
    const read = (key: string) => String(values.get(key) ?? "");
    const body =
      mode === "login"
        ? { identity: read("identity"), password: read("password") }
        : mode === "register"
          ? {
              username: read("username"),
              email: read("email"),
              password: read("password"),
            }
          : mode === "verify-email"
            ? { token }
            : mode === "reset-password"
              ? { token, password: read("password") }
              : { email: read("email") };
    void action(mode, body).then((succeeded) => {
      if (succeeded) form.reset();
    });
  }
  const titles: Record<Mode, string> = {
    login: "Anmelden",
    register: "Registrieren",
    "request-verification": "Bestätigungslink anfordern",
    "request-password-reset": "Passwort-Reset anfordern",
    "verify-email": "E-Mail bestätigen",
    "reset-password": "Neues Passwort speichern",
  };
  return (
    <details
      id="konto"
      className="account"
      open={expanded}
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary>
        {user
          ? `Konto: ${user.username}`
          : "Konto · Anmelden oder registrieren"}
      </summary>
      <p>
        Öffentliche Statistiken können Sie jederzeit ohne Konto vergleichen.
      </p>
      <details id="kontohinweise">
        <summary>Kontohinweise und Speichergrenzen</summary>
        <p>
          Die Registrierung ist kostenlos. Ihre E-Mail-Adresse wird für
          Bestätigung und Passwortzurücksetzung verwendet; diese Nachrichten
          werden über den genehmigten Gmail-Versand von Google versendet.
          Persönliche Dashboards, Formeln und Exporte sind zunächst privat.
        </p>
        <p>
          Sie können Ihre Kontodaten herunterladen und mit Ihrem aktuellen
          Passwort das Konto schließen sowie die Löschung beantragen. Die
          Schließung sperrt sofort Anmeldung und sämtliche Freigaben. Der
          Betreiber bearbeitet den Löschantrag innerhalb von 30 Tagen und
          bestätigt die tatsächliche Löschung getrennt. Amtliche Originaldaten
          bleiben erhalten; persönliche Analysebelege werden nicht pauschal
          dauerhaft aufbewahrt.
        </p>
        <p>
          Verschlüsselte Versandinhalte werden nach Versand, endgültigem Fehler
          oder Linkablauf entfernt, anonyme Versandbelege nach sieben Tagen.
          Kopien beim Mailanbieter und Empfänger unterliegen deren Aufbewahrung.
        </p>
        <p>
          Pro Konto: zehn aktive Dashboards, zwanzig aktive Formeln, jeweils
          höchstens 1.000 aktuelle und archivierte Einträge insgesamt. Dazu
          getrennt zwanzig unveränderliche Datenmanifeste, fünfzig Revisionen je
          Dashboard, zwanzig Versionen je Formel und fünf aktive Freigabelinks
          je Dashboard. Löschen gibt aktive Plätze frei; historische Belege
          werden dabei nicht automatisch gelöscht. Der gebündelte Kontoexport im
          Browser umfasst bis zu 64 MiB; größere vollständige Exporte werden
          beim Betreiber angefordert.
        </p>
      </details>
      {user ? (
        <div>
          <p>
            <a href="/personal">Mein privater Datenbereich →</a>
          </p>
          <AccountManagement
            getCsrf={csrf}
            onClosed={() => {
              setUser(null);
              setMessage(
                "Konto geschlossen und Löschantrag erfasst. Die vollständige Datenlöschung wird gesondert bestätigt.",
              );
            }}
          />
          <p>
            Angemeldet als <strong>{user.username}</strong> · E-Mail bestätigt
          </p>
          <p>
            Session gültig bis{" "}
            {new Date(user.expiresAt).toLocaleString("de-DE")}
          </p>
          <button
            disabled={busy}
            onClick={() => void action("refresh", {}, true)}
          >
            Session erneuern
          </button>{" "}
          <button
            disabled={busy}
            onClick={() => void action("logout", {}, true)}
          >
            Abmelden
          </button>{" "}
          <button
            disabled={busy}
            onClick={() => void action("revoke", {}, true)}
          >
            Alle Sessions abmelden
          </button>
        </div>
      ) : (
        <>
          <nav aria-label="Kontoaktionen">
            {(
              [
                "login",
                "register",
                "request-verification",
                "request-password-reset",
              ] as Mode[]
            ).map((m) => (
              <button
                key={m}
                disabled={busy}
                aria-pressed={mode === m}
                onClick={() => {
                  setMode(m);
                  setToken("");
                  setMessage("");
                }}
              >
                {titles[m]}
              </button>
            ))}
          </nav>
          <h2>{titles[mode]}</h2>
          <p>
            Anmeldung erfordert eine bestätigte E-Mail. Passwörter: 12 bis 128
            Zeichen.
          </p>
          <form key={mode} onSubmit={submit}>
            {mode === "login" && (
              <label>
                E-Mail oder Benutzername
                <input
                  name="identity"
                  autoComplete="username"
                  required
                  maxLength={254}
                />
              </label>
            )}
            {mode === "register" && (
              <div>
                <label>
                  Benutzername
                  <input
                    name="username"
                    autoComplete="username"
                    required
                    minLength={3}
                    maxLength={40}
                    pattern="[A-Za-z0-9_-]{3,40}"
                    aria-describedby="username-help"
                  />
                </label>
                <small id="username-help">
                  3–40 Zeichen: Buchstaben, Ziffern, Unterstrich oder
                  Bindestrich.
                </small>
              </div>
            )}
            {[
              "register",
              "request-verification",
              "request-password-reset",
            ].includes(mode) && (
              <label>
                E-Mail
                <input
                  name="email"
                  type="email"
                  autoComplete="email"
                  required
                  maxLength={254}
                />
              </label>
            )}
            {["login", "register", "reset-password"].includes(mode) && (
              <label>
                Passwort
                <input
                  name="password"
                  type="password"
                  required
                  minLength={12}
                  maxLength={128}
                  autoComplete={
                    mode === "login" ? "current-password" : "new-password"
                  }
                />
              </label>
            )}
            {["verify-email", "reset-password"].includes(mode) && (
              <label>
                Einmaliger Code
                <input
                  type="password"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  required
                  minLength={43}
                  maxLength={43}
                  autoComplete="off"
                />
              </label>
            )}
            <button type="submit" className="primary" disabled={busy}>
              {busy ? "Bitte warten …" : titles[mode]}
            </button>
          </form>
        </>
      )}
      {message && (
        <p role="status" aria-live="polite">
          {message}
        </p>
      )}
    </details>
  );
}
