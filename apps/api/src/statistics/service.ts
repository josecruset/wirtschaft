import {
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { DatabaseService } from "../database.service";
import { BadRequestException } from "@nestjs/common";
import { ObservationDto } from "./dto";
import {
  binding,
  decodeCursor,
  encodeCursor,
  FREQUENCIES,
  type Kind,
  type QueryOptions,
} from "./query";
const include = {
  indicator: true,
  region: true,
  dataset: { include: { data_source: true } },
} satisfies Prisma.seriesInclude;
type SeriesRecord = Prisma.seriesGetPayload<{ include: typeof include }>;
const isoDate = (value: Date | null) =>
  value?.toISOString().slice(0, 10) ?? null;
const sourceDto = (s: Prisma.data_sourceGetPayload<object>) => ({
  id: s.id,
  name: s.name,
  url: s.homepage_url,
  license: s.license_name,
  licenseUrl: s.license_url,
});
const indicatorDto = (s: Prisma.indicatorGetPayload<object>) => ({
  id: s.id,
  code: s.code,
  name: s.name,
  category: s.category,
  definition: s.definition,
  unit: s.canonical_unit,
});
const regionDto = (s: Prisma.regionGetPayload<object>) => ({
  id: s.id,
  code: s.code,
  name: s.name,
  kind: s.kind,
});
const datasetDto = (
  d: Prisma.datasetGetPayload<{ include: { data_source: true } }>,
) => ({
  id: d.id,
  sourceId: d.data_source_id,
  externalCode: d.external_code,
  title: d.title,
  description: d.description,
  sourceUrl: d.source_url,
  methodologyUrl: d.methodology_url,
  lastImportedAt: d.last_imported_at?.toISOString() ?? null,
  licenseUrl: d.data_source.license_url,
  source: sourceDto(d.data_source),
  attribution: `Source: ${d.data_source.name}, ${d.source_url ?? d.external_code}. Original measurements; consult the linked source license and methodology.`,
});
export const seriesDto = (s: SeriesRecord) => ({
  id: s.id,
  indicatorId: s.indicator_id,
  regionId: s.region_id,
  datasetId: s.dataset_id,
  externalSeriesCode: s.external_series_code,
  frequency: Object.entries(FREQUENCIES).find(
    ([, code]) => code === s.frequency,
  )![0],
  unit: s.unit,
  baseYear: s.base_year,
  seasonalAdjustment: s.seasonal_adjustment,
  methodology: s.methodology_variant,
  timeZone: s.time_zone,
  weekStartsOn: s.week_starts_on,
  firstAvailable: isoDate(s.first_available),
  lastAvailable: isoDate(s.last_available),
  indicator: indicatorDto(s.indicator),
  region: regionDto(s.region),
  dataset: datasetDto(s.dataset),
  warnings:
    s.dataset.external_code === "prc_hicp_minr"
      ? [
          s.unit === "index"
            ? `HICP index level, not annual inflation percent. Index basis ${s.base_year === null ? "unknown" : `${s.base_year}=100`}; ${s.methodology_variant}; HICP differs from national CPI.`
            : `HICP source measurement in ${s.unit}; ${s.methodology_variant}. HICP differs from national CPI.`,
          "Historical reference periods use currently available source values. Complete official revisions before first ingestion are unavailable; retained imported revisions only.",
        ]
      : [
          "Compare definitions, units, index bases, frequencies and seasonal adjustment before combining series.",
        ],
});
const stamp = (column: string) =>
  `to_char(${column} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
export const OBSERVATIONS_SQL = `SELECT o.id::text AS id,o.period_start::text AS "periodStart",o.period_end::text AS "periodEnd",
  o.value::text AS value,o.data_status AS status,o.status_reason AS "statusReason",o.revision_no AS "revisionNo",o.source_vintage AS "sourceVintage",
  ${stamp("o.source_published_at")} AS "publishedAt",${stamp("o.imported_at")} AS "importedAt",
  ${stamp("p.source_updated_at")} AS "sourceUpdatedAt",${stamp("p.retrieved_at")} AS "retrievedAt",p.source_flags AS "sourceFlags",
  p.payload_sha256 AS "payloadSha256",p.source_url AS "sourceUrl",p.attribution
  FROM (SELECT DISTINCT ON (period_start) * FROM observation WHERE series_id=$1::uuid AND period_start >= $2::date AND period_start < $3::date
    AND imported_at <= $4::timestamptz AND id <= $5::bigint AND ($6::date IS NULL OR period_start > $6)
    AND ($8::integer IS NULL OR revision_no=$8) AND ($9::text IS NULL OR source_vintage=$9)
    ORDER BY period_start,revision_no DESC LIMIT $7) o
  LEFT JOIN LATERAL (SELECT * FROM public_observation_provenance WHERE observation_id=o.id LIMIT 1) p ON true ORDER BY o.period_start`;
@Injectable()
export class StatisticsService {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
  ) {}
  async comparisonInputs(
    selections: {
      seriesId: string;
      revisionNo?: number;
      sourceVintage?: string;
    }[],
    bounds: { from: string; to: string; asOf?: string },
    reviewed = false,
  ) {
    await this.database.assertPublicRole().catch(() => {
      throw new ServiceUnavailableException();
    });
    try {
      // One MVCC snapshot covers every selected series: no per-series page/clock drift,
      // and no lock-order dependency on the multi-series importer.
      const result = await this.database.prisma.$transaction(
        async (tx) => {
          const records = await tx.series.findMany({
            where: {
              id: { in: selections.map((s) => s.seriesId) },
              dataset: { is_public: true },
            },
            include,
          });
          if (records.length !== selections.length)
            throw new NotFoundException();
          const [snapshot] = await tx.$queryRawUnsafe<
            { cutoff: string; watermark: string }[]
          >(
            `SELECT ${stamp("coalesce($1::timestamptz,clock_timestamp())")} AS cutoff, '9223372036854775807'::text AS watermark`,
            bounds.asOf ?? null,
          );
          const inputs = [];
          let total = 0;
          for (const selection of selections) {
            const observations = await tx.$queryRawUnsafe<ObservationDto[]>(
              OBSERVATIONS_SQL,
              selection.seriesId,
              bounds.from,
              bounds.to,
              snapshot!.cutoff,
              snapshot!.watermark,
              null,
              2001,
              selection.revisionNo ?? null,
              selection.sourceVintage ?? null,
            );
            total += observations.length;
            if (observations.length > 2000 || total > 8000)
              throw new BadRequestException();
            inputs.push({
              series: seriesDto(
                records.find((s) => s.id === selection.seriesId)!,
              ),
              observations,
            });
          }
          const semantics = reviewed
            ? Object.fromEntries(
                (
                  await tx.$queryRawUnsafe<
                    {
                      series_id: string;
                      metadata: import("../formulas/model").Semantics;
                    }[]
                  >(
                    "SELECT series_id,metadata FROM public_series_semantics WHERE series_id=ANY($1::uuid[])",
                    selections.map((s) => s.seriesId),
                  )
                ).map((r) => [r.series_id, r.metadata]),
              )
            : {};
          return { inputs, snapshotAt: snapshot!.cutoff, semantics };
        },
        {
          isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
          maxWait: 2000,
          timeout: 8000,
        },
      );
      // Fresh statement snapshot: publication withdrawn during the computation must fail closed.
      const publicCount = await this.database.prisma.series.count({
        where: {
          id: { in: selections.map((s) => s.seriesId) },
          dataset: { is_public: true },
        },
      });
      if (publicCount !== selections.length) throw new NotFoundException();
      return result;
    } catch (error) {
      if (
        error instanceof NotFoundException ||
        error instanceof BadRequestException
      )
        throw error;
      throw new ServiceUnavailableException();
    }
  }
  async catalog(kind: Exclude<Kind, "observations">, q: QueryOptions) {
    const cursor = decodeCursor(kind, q);
    try {
      await this.database.assertPublicRole();
      const prisma = this.database.prisma;
      const page = {
        take: q.limit + 1,
        orderBy: { id: "asc" as const },
        ...(cursor ? { where: { id: { gt: cursor.after } } } : {}),
      };
      const id = cursor ? { id: { gt: cursor.after } } : {};
      const search = (fields: string[]) =>
        q.q
          ? {
              OR: fields.map((field) => ({
                [field]: { contains: q.q, mode: "insensitive" },
              })),
            }
          : {};
      let items: { id: string }[];
      switch (kind) {
        case "indicators":
          items = (
            await prisma.indicator.findMany({
              ...page,
              where: {
                ...id,
                series: { some: { dataset: { is_public: true } } },
                ...(q.category ? { category: q.category } : {}),
                ...(q.code ? { code: q.code } : {}),
                ...search(["name", "code"]),
              },
            })
          ).map(indicatorDto);
          break;
        case "regions":
          items = (
            await prisma.region.findMany({
              ...page,
              where: {
                ...id,
                series: { some: { dataset: { is_public: true } } },
                ...(q.code ? { code: q.code } : {}),
                ...(q.kind ? { kind: q.kind } : {}),
                ...search(["name", "code"]),
              },
            })
          ).map(regionDto);
          break;
        case "sources":
          items = (
            await prisma.data_source.findMany({
              ...page,
              where: {
                ...id,
                dataset: { some: { is_public: true } },
                ...search(["name"]),
              },
            })
          ).map(sourceDto);
          break;
        case "datasets":
          items = (
            await prisma.dataset.findMany({
              ...page,
              where: {
                ...id,
                is_public: true,
                ...(q.sourceId ? { data_source_id: q.sourceId } : {}),
                ...search(["title", "external_code"]),
              },
              include: { data_source: true },
            })
          ).map(datasetDto);
          break;
        case "series":
          items = (
            await prisma.series.findMany({
              ...page,
              where: {
                ...id,
                dataset: {
                  is_public: true,
                  ...(q.sourceId ? { data_source_id: q.sourceId } : {}),
                },
                ...(q.indicatorId ? { indicator_id: q.indicatorId } : {}),
                ...(q.regionId ? { region_id: q.regionId } : {}),
                ...(q.region ? { region: { code: q.region } } : {}),
                ...(q.datasetId ? { dataset_id: q.datasetId } : {}),
                ...(q.frequency ? { frequency: FREQUENCIES[q.frequency] } : {}),
                ...(q.unit ? { unit: q.unit } : {}),
                ...(q.methodology
                  ? { methodology_variant: q.methodology }
                  : {}),
                ...(q.seasonalAdjustment
                  ? { seasonal_adjustment: q.seasonalAdjustment }
                  : {}),
                ...(q.from
                  ? {
                      first_available: { lt: new Date(q.to!) },
                      last_available: { gte: new Date(q.from) },
                    }
                  : {}),
              },
              include,
            })
          ).map(seriesDto);
          break;
      }
      const more = items.length > q.limit;
      items = items.slice(0, q.limit);
      return {
        items,
        nextCursor: more
          ? encodeCursor({
              version: 1,
              kind,
              binding: binding(kind, q),
              after: items.at(-1)!.id,
            })
          : null,
      };
    } catch {
      throw new ServiceUnavailableException();
    }
  }
  async observations(seriesId: string, q: QueryOptions) {
    const cursor = decodeCursor("observations", q, seriesId);
    await this.database.assertPublicRole().catch(() => {
      throw new ServiceUnavailableException();
    });
    try {
      return await this.database.prisma.$transaction(
        async (tx) => {
          await tx.$queryRawUnsafe(
            "SELECT pg_advisory_xact_lock(hashtextextended($1::text,4))::text",
            seriesId,
          );
          const found = await tx.series.findFirst({
            where: { id: seriesId, dataset: { is_public: true } },
            include,
          });
          if (!found) throw new NotFoundException();
          const snapshots = await tx.$queryRawUnsafe<
            { watermark: string; cutoff: string }[]
          >(
            `SELECT coalesce(max(id),0)::text AS watermark, ${stamp("coalesce($2::timestamptz,clock_timestamp())")} AS cutoff FROM observation WHERE series_id=$1::uuid`,
            seriesId,
            q.asOf ?? null,
          );
          const snapshot = snapshots[0]!;
          const cutoff = cursor?.cutoff ?? snapshot.cutoff;
          const watermark = cursor?.watermark ?? snapshot.watermark;
          const result = await tx.$queryRawUnsafe<{ periodStart: string }[]>(
            OBSERVATIONS_SQL,
            seriesId,
            q.from,
            q.to,
            cutoff,
            watermark,
            cursor?.after ?? null,
            q.limit + 1,
            q.revisionNo ?? null,
            q.sourceVintage ?? null,
          );
          // Re-check publication after waiting/reading; never return a dataset hidden during this transaction.
          if (
            !(await tx.series.findFirst({
              where: { id: seriesId, dataset: { is_public: true } },
              select: { id: true },
            }))
          )
            throw new NotFoundException();
          const more = result.length > q.limit;
          const observations = result.slice(0, q.limit);
          const series = seriesDto(found);
          return {
            series,
            observations,
            snapshotAt: cutoff,
            nextCursor: more
              ? encodeCursor({
                  version: 1,
                  kind: "observations",
                  binding: binding("observations", q, seriesId),
                  after: observations.at(-1)!.periodStart,
                  cutoff,
                  watermark,
                })
              : null,
            warnings: series.warnings,
          };
        },
        {
          isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
          maxWait: 2000,
          timeout: 8000,
        },
      );
    } catch (error) {
      if (error instanceof NotFoundException) throw error;
      throw new ServiceUnavailableException();
    }
  }
}
