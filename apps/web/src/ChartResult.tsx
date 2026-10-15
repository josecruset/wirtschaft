import { AnalysisChart } from "./AnalysisChart";
import { useState } from "react";
import type { components } from "@wirtschaft/contracts";
import { ComparisonChart } from "./ComparisonChart";
import { FormulaChart } from "./FormulaChart";
import { csrf } from "./Account";
type Result =
  | components["schemas"]["ComparisonResponseDto"]
  | components["schemas"]["FormulaResult"]
  | components["schemas"]["SharedFormulaResult"]
  | components["schemas"]["AnalysisResult"]
  | components["schemas"]["SharedAnalysisResult"];
export function ChartResult({
  result,
  chartType,
  exportTarget,
}: {
  result: Result;
  chartType: "line" | "table";
  exportTarget?: {
    dashboardId: string;
    revisionNo: number;
    chartId: string;
    disabled: boolean;
  };
}) {
  const [offset, setOffset] = useState(0),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function download(format: "csv" | "xlsx") {
    if (!exportTarget || exportTarget.disabled) return;
    setBusy(true);
    setError("");
    try {
      const r = await fetch(
        `/api/v1/dashboards/${exportTarget.dashboardId}/exports`,
        {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          headers: {
            "Content-Type": "application/json",
            "X-CSRF-Token": csrf(),
          },
          body: JSON.stringify({
            revisionNo: exportTarget.revisionNo,
            chartId: exportTarget.chartId,
            format,
            offset,
            limit: 24,
          }),
        },
      );
      if (!r.ok)
        throw new Error(
          r.status === 413
            ? "Export überschreitet ein Größen- oder Zelllimit (2 MiB / 32.767 Zeichen)."
            : "Export nicht verfügbar. Sitzung und aktuelle Datenrechte prüfen.",
        );
      const blob = await r.blob(),
        url = URL.createObjectURL(blob),
        a = document.createElement("a");
      a.href = url;
      a.download = `wirtschaft-pinned.${format}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Export fehlgeschlagen.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {"kind" in result && result.kind === "analysis" ? (
        <AnalysisChart
          result={result}
          chartType={chartType}
          onWindowChange={setOffset}
        />
      ) : "kind" in result ? (
        <FormulaChart
          result={result}
          chartType={chartType}
          onWindowChange={setOffset}
        />
      ) : (
        <ComparisonChart
          result={result}
          chartType={chartType}
          onWindowChange={setOffset}
        />
      )}
      {exportTarget && (
        <div className="export-controls">
          <p>
            Ergebniszeilen der Haupttabelle {offset + 1}–
            {Math.min(offset + 24, result.periods.length)} und vollständige
            Revisionsbelege exportieren. XLSX erhält Dezimalwerte als Text.
            CSV-ID- und Wertspalten als Text importieren; gefährliche
            Zellanfänge erhalten ein Apostroph.
          </p>
          <button
            disabled={busy || exportTarget.disabled}
            onClick={() => void download("csv")}
          >
            CSV exportieren
          </button>
          <button
            disabled={busy || exportTarget.disabled}
            onClick={() => void download("xlsx")}
          >
            XLSX exportieren
          </button>
          {error && <p role="alert">{error}</p>}
        </div>
      )}
    </>
  );
}
