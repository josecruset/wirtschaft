import { useState } from "react";
import type { components } from "@wirtschaft/contracts";
import { requestJson, type ComparisonRequest } from "./comparison";
export function CorrelationPanel({ request }: { request: ComparisonRequest }) {
  const [lag, setLag] = useState(0),
    [result, setResult] = useState<
      components["schemas"]["CorrelationResult"] | null
    >(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  return (
    <section
      className="saved-dashboard"
      aria-label="Korrelation kompatibler Reihen"
    >
      <h2>Korrelation vergleichbarer Reihen</h2>
      <p>
        Genau zwei Reihen derselben Kennzahldefinition. Lag verbindet x(t) mit
        y(t + Lag); fehlende Werte werden paarweise ausgeschlossen. Keine
        Frequenzumrechnung und keine Kausalitätsaussage.
      </p>
      <label>
        Korrelations-Lag (Perioden)
        <input
          type="number"
          min={0}
          max={12}
          value={lag}
          onChange={(e) => {
            setLag(Number(e.target.value));
            setResult(null);
          }}
        />
      </label>
      <button
        disabled={busy || request.series.length !== 2}
        onClick={() => {
          setBusy(true);
          setResult(null);
          setError("");
          void requestJson<components["schemas"]["CorrelationResult"]>(
            "/analysis/correlation",
            undefined,
            { request, lag },
          )
            .then(setResult)
            .catch((e) => setError(e.message))
            .finally(() => setBusy(false));
        }}
      >
        Korrelation berechnen
      </button>
      {error && <p role="alert">{error}</p>}
      {result && (
        <>
          <p>
            Pearson: {result.pearson} · Kovarianz: {result.covariance} (
            {result.covarianceDefinition}) · N = {result.n} · Ausgeschlossene
            Paare: {result.missingPairs} · {result.from} bis {result.to},{" "}
            {result.frequency}, Lag {result.lag}.
          </p>
          <p>{result.warning}</p>
        </>
      )}
    </section>
  );
}
