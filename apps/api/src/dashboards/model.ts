import { parseAnalysis, type AnalysisRequest } from "../cross-analysis/model";
import { parseFormulaRequest, type FormulaRequest } from "../formulas/manifest";
import { BadRequestException } from "@nestjs/common";
import { parseComparison, type ComparisonRequest } from "../analysis/model";
import { uuid } from "../statistics/query";
export interface Tile {
  id: string;
  title: string;
  chartType: "line" | "table";
  layout: { x: number; y: number; w: number; h: number };
  request: ComparisonRequest | FormulaRequest | AnalysisRequest;
  manifestId?: string;
  state?: "available" | "unavailable";
  payload?: string;
  checksum?: string;
  result?: unknown;
}
export interface Dashboard {
  id: string;
  version: number;
  revisionNo: number;
  title: string;
  description: string;
  charts: Tile[];
  visibility: "private" | "public";
  publishedRevisionNo: number | null;
}
export function object(raw: unknown, keys: string[], required = keys) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new BadRequestException();
  const b = raw as Record<string, unknown>;
  if (
    Object.keys(b).some((k) => !keys.includes(k)) ||
    required.some((k) => !(k in b))
  )
    throw new BadRequestException();
  return b;
}
export function label(raw: unknown, max = 120, empty = false): string {
  if (
    typeof raw !== "string" ||
    raw.length > max ||
    (!empty && !raw.trim()) ||
    Array.from(raw).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  )
    throw new BadRequestException();
  return raw.trim();
}
export function integer(raw: unknown, min: number, max: number): number {
  if (!Number.isInteger(raw) || Number(raw) < min || Number(raw) > max)
    throw new BadRequestException();
  return Number(raw);
}
export function version(header: unknown): number {
  if (typeof header !== "string" || !/^"[1-9][0-9]{0,9}"$/.test(header))
    throw new BadRequestException();
  return integer(Number(header.slice(1, -1)), 1, 2147483646);
}
export function configuration(raw: unknown) {
  const b = object(raw, ["title", "description", "charts"]);
  if (!Array.isArray(b.charts) || b.charts.length > 8)
    throw new BadRequestException();
  const charts: Tile[] = b.charts.map((rawTile) => {
    const t = object(
      rawTile,
      ["id", "title", "chartType", "layout", "request", "manifestId"],
      ["id", "title", "chartType", "layout", "request"],
    );
    const l = object(t.layout, ["x", "y", "w", "h"]);
    const layout = {
      x: integer(l.x, 0, 11),
      y: integer(l.y, 0, 100),
      w: integer(l.w, 1, 12),
      h: integer(l.h, 1, 12),
    };
    if (
      layout.x + layout.w > 12 ||
      !["line", "table"].includes(String(t.chartType))
    )
      throw new BadRequestException();
    return {
      id: uuid(String(t.id)),
      title: label(t.title),
      chartType: t.chartType as "line" | "table",
      layout,
      request:
        t.request && typeof t.request === "object" && "kind" in t.request
          ? (t.request as { kind: unknown }).kind === "analysis"
            ? parseAnalysis(t.request)
            : parseFormulaRequest(t.request)
          : parseComparison(t.request),
      ...(t.manifestId !== undefined
        ? { manifestId: uuid(String(t.manifestId)) }
        : {}),
    };
  });
  if (new Set(charts.map((t) => t.id)).size !== charts.length)
    throw new BadRequestException();
  return {
    title: label(b.title),
    description: label(b.description, 1000, true),
    charts,
  };
}
