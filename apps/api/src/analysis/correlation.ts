import Decimal from "decimal.js";
import { ComparisonError, type alignComparison } from "./model";
const D = Decimal.clone({ precision: 60, rounding: Decimal.ROUND_HALF_EVEN });
export function correlation(
  result: ReturnType<typeof alignComparison>,
  lag: number,
) {
  if (
    result.series.length !== 2 ||
    !Number.isInteger(lag) ||
    lag < 0 ||
    lag > 12
  )
    throw new ComparisonError(
      "invalid_correlation",
      "Genau zwei fachlich vergleichbare Reihen und 0–12 Kalenderperioden Lag erforderlich.",
    );
  const pairs: [Decimal, Decimal][] = [];
  for (let i = 0; i + lag < result.periods.length; i++) {
    const x = result.periods[i]!.values[0]!.value,
      y = result.periods[i + lag]!.values[1]!.value;
    if (x !== null && y !== null) pairs.push([new D(x), new D(y)]);
  }
  if (pairs.length < 3)
    throw new ComparisonError(
      "insufficient_pairs",
      "Mindestens drei vollständige Periodenpaare erforderlich.",
    );
  const mean = (i: 0 | 1) =>
    pairs.reduce((s, p) => s.plus(p[i]), new D(0)).div(pairs.length);
  const mx = mean(0),
    my = mean(1);
  let xx = new D(0),
    yy = new D(0),
    xy = new D(0);
  for (const [x, y] of pairs) {
    const a = x.minus(mx),
      b = y.minus(my);
    xx = xx.plus(a.times(a));
    yy = yy.plus(b.times(b));
    xy = xy.plus(a.times(b));
  }
  if (xx.isZero() || yy.isZero())
    throw new ComparisonError(
      "constant_series",
      "Konstante Reihen besitzen keine definierte Pearson-Korrelation.",
    );
  return {
    pearson: xy.div(xx.times(yy).sqrt()).toFixed(10),
    covariance: xy.div(pairs.length).toFixed(10),
    covarianceDefinition: "population (divide by N)",
    n: pairs.length,
    lag,
    lagDefinition: "x(t) with y(t+lag), canonical calendar periods",
    candidatePairs: result.periods.length - lag,
    missingPairs: result.periods.length - lag - pairs.length,
    from: result.from,
    to: result.to,
    frequency: result.series[0]!.metadata.frequency,
    unit: result.unit,
    snapshotAt: result.snapshotAt,
    warning:
      "Korrelation ist keine Kausalität. Paarweiser Ausschluss fehlender Werte; keine Interpolation oder automatische Frequenzanpassung.",
  };
}
