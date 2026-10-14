import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
export class IndicatorDto {
  @ApiProperty({ type: String, format: "uuid" }) id!: string;
  @ApiProperty({ type: String }) code!: string;
  @ApiProperty({ type: String }) name!: string;
  @ApiProperty({ type: String }) category!: string;
  @ApiProperty({ type: String }) definition!: string;
  @ApiProperty({ type: String }) unit!: string;
}
export class RegionDto {
  @ApiProperty({ type: String, format: "uuid" }) id!: string;
  @ApiProperty({ type: String }) code!: string;
  @ApiProperty({ type: String }) name!: string;
  @ApiProperty({ enum: ["country", "subnational", "aggregate"] }) kind!: string;
}
export class SourceDto {
  @ApiProperty({ type: String, format: "uuid" }) id!: string;
  @ApiProperty({ type: String }) name!: string;
  @ApiProperty({ type: String, format: "uri", nullable: true }) url!:
    string | null;
  @ApiProperty({ type: String, nullable: true }) license!: string | null;
  @ApiProperty({ type: String, format: "uri", nullable: true }) licenseUrl!:
    string | null;
}
export class DatasetDto {
  @ApiProperty({ type: String, format: "uuid" }) id!: string;
  @ApiProperty({ type: String, format: "uuid" }) sourceId!: string;
  @ApiProperty({ type: String }) externalCode!: string;
  @ApiProperty({ type: String }) title!: string;
  @ApiProperty({ type: String, nullable: true }) description!: string | null;
  @ApiProperty({ type: String, format: "uri", nullable: true }) sourceUrl!:
    string | null;
  @ApiProperty({ type: String, format: "uri", nullable: true })
  methodologyUrl!: string | null;
  @ApiProperty({ type: String, format: "date-time", nullable: true })
  lastImportedAt!: string | null;
  @ApiProperty({ type: String, format: "uri", nullable: true }) licenseUrl!:
    string | null;
  @ApiProperty({ type: SourceDto }) source!: SourceDto;
  @ApiProperty({ type: String }) attribution!: string;
}
export class SeriesDto {
  @ApiProperty({ type: String, format: "uuid" }) id!: string;
  @ApiProperty({ type: String, format: "uuid" }) indicatorId!: string;
  @ApiProperty({ type: String, format: "uuid" }) regionId!: string;
  @ApiProperty({ type: String, format: "uuid" }) datasetId!: string;
  @ApiProperty({ type: String, nullable: true }) externalSeriesCode!:
    string | null;
  @ApiProperty({ enum: ["daily", "weekly", "monthly", "quarterly", "annual"] })
  frequency!: string;
  @ApiProperty({ type: String }) unit!: string;
  @ApiProperty({ type: "integer", format: "int32", nullable: true }) baseYear!:
    number | null;
  @ApiProperty({
    enum: ["unadjusted", "seasonally_adjusted", "calendar_adjusted"],
  })
  seasonalAdjustment!: string;
  @ApiProperty({ type: String }) methodology!: string;
  @ApiProperty({ type: String }) timeZone!: string;
  @ApiProperty({ type: "integer", format: "int32" }) weekStartsOn!: number;
  @ApiProperty({ type: String, format: "date", nullable: true })
  firstAvailable!: string | null;
  @ApiProperty({ type: String, format: "date", nullable: true })
  lastAvailable!: string | null;
  @ApiProperty({ type: IndicatorDto }) indicator!: IndicatorDto;
  @ApiProperty({ type: RegionDto }) region!: RegionDto;
  @ApiProperty({ type: DatasetDto }) dataset!: DatasetDto;
  @ApiProperty({ type: [String] }) warnings!: string[];
}
export class ObservationDto {
  @ApiProperty({
    type: String,
    pattern: "^[1-9][0-9]{0,18}$",
    description: "Exact observation identity as decimal text.",
  })
  id!: string;
  @ApiProperty({ type: String, format: "date" }) periodStart!: string;
  @ApiProperty({
    type: String,
    format: "date",
    description: "Exclusive canonical calendar boundary.",
  })
  periodEnd!: string;
  @ApiProperty({
    type: String,
    pattern: "^-?[0-9]{1,20}([.][0-9]{1,10})?$",
    description:
      "Exact PostgreSQL numeric(30,10) decimal text; never a JavaScript floating-point number.",
    nullable: true,
  })
  value!: string | null;
  @ApiProperty({
    enum: [
      "final",
      "provisional",
      "estimated",
      "missing",
      "suppressed",
      "retracted",
    ],
  })
  status!: string;
  @ApiProperty({ type: String, nullable: true }) statusReason!: string | null;
  @ApiProperty({ type: "integer", format: "int32", minimum: 1 })
  revisionNo!: number;
  @ApiProperty({ type: String }) sourceVintage!: string;
  @ApiProperty({
    type: String,
    format: "date-time",
    description:
      "Official publication time, null when unknown; never derived from retrieval/update time.",
    nullable: true,
  })
  publishedAt!: string | null;
  @ApiProperty({ type: String, format: "date-time" }) importedAt!: string;
  @ApiProperty({
    type: String,
    format: "date-time",
    description:
      "Publisher dataset update marker, not the observation publication date.",
    nullable: true,
  })
  sourceUpdatedAt!: string | null;
  @ApiProperty({ type: String, format: "date-time", nullable: true })
  retrievedAt!: string | null;
  @ApiProperty({ type: String, nullable: true }) sourceFlags!: string | null;
  @ApiProperty({ type: String, nullable: true }) payloadSha256!: string | null;
  @ApiProperty({ type: String, format: "uri", nullable: true }) sourceUrl!:
    string | null;
  @ApiProperty({ type: String, nullable: true }) attribution!: string | null;
}
export class ObservationsResponseDto {
  @ApiProperty({ type: SeriesDto }) series!: SeriesDto;
  @ApiProperty({ type: [ObservationDto] }) observations!: ObservationDto[];
  @ApiProperty({
    type: String,
    format: "date-time",
    description:
      "Inclusive DB ingestion-time cutoff. Cursor also pins an observation identity watermark across later revisions.",
  })
  snapshotAt!: string;
  @ApiProperty({ type: String, nullable: true }) nextCursor!: string | null;
  @ApiProperty({ type: [String] }) warnings!: string[];
}
export class IndicatorPage {
  @ApiProperty({ type: [IndicatorDto] }) items!: IndicatorDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor!: string | null;
}
export class RegionPage {
  @ApiProperty({ type: [RegionDto] }) items!: RegionDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor!: string | null;
}
export class SourcePage {
  @ApiProperty({ type: [SourceDto] }) items!: SourceDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor!: string | null;
}
export class DatasetPage {
  @ApiProperty({ type: [DatasetDto] }) items!: DatasetDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor!: string | null;
}
export class SeriesPage {
  @ApiProperty({ type: [SeriesDto] }) items!: SeriesDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor!: string | null;
}
export class CatalogQuery {
  @ApiPropertyOptional({
    type: "integer",
    minimum: 1,
    maximum: 200,
    default: 50,
  })
  limit?: number;
  @ApiPropertyOptional({
    maxLength: 4096,
    description:
      "Opaque keyset cursor bound to endpoint and filters; page size may change.",
  })
  cursor?: string;
}
export class IndicatorQuery extends CatalogQuery {
  @ApiPropertyOptional({ type: String, maxLength: 200 }) q?: string;
  @ApiPropertyOptional({ type: String, maxLength: 200 }) code?: string;
  @ApiPropertyOptional({ type: String, maxLength: 200 }) category?: string;
}
export class RegionQuery extends CatalogQuery {
  @ApiPropertyOptional({ type: String, maxLength: 200 }) q?: string;
  @ApiPropertyOptional({ type: String, maxLength: 200 }) code?: string;
  @ApiPropertyOptional({
    type: String,
    enum: ["country", "subnational", "aggregate"],
  })
  kind?: string;
}
export class SourceQuery extends CatalogQuery {
  @ApiPropertyOptional({ type: String, maxLength: 200 }) q?: string;
}
export class DatasetQuery extends CatalogQuery {
  @ApiPropertyOptional({ type: String, maxLength: 200 }) q?: string;
  @ApiPropertyOptional({ type: String, maxLength: 200, format: "uuid" })
  sourceId?: string;
}
export class SeriesQuery extends CatalogQuery {
  @ApiPropertyOptional({ type: String, maxLength: 200, format: "uuid" })
  indicatorId?: string;
  @ApiPropertyOptional({
    type: String,
    maxLength: 40,
    pattern: "^[A-Z0-9_-]{1,40}$",
    description: "Region code; mutually exclusive with regionId.",
  })
  region?: string;
  @ApiPropertyOptional({ type: String, maxLength: 200, format: "uuid" })
  regionId?: string;
  @ApiPropertyOptional({ type: String, maxLength: 200, format: "uuid" })
  datasetId?: string;
  @ApiPropertyOptional({ type: String, maxLength: 200, format: "uuid" })
  sourceId?: string;
  @ApiPropertyOptional({
    type: String,
    enum: ["daily", "weekly", "monthly", "quarterly", "annual"],
  })
  frequency?: string;
  @ApiPropertyOptional({ type: String, maxLength: 200 }) unit?: string;
  @ApiPropertyOptional({
    type: String,
    enum: ["unadjusted", "seasonally_adjusted", "calendar_adjusted"],
  })
  seasonalAdjustment?: string;
  @ApiPropertyOptional({ type: String, maxLength: 200 }) methodology?: string;
  @ApiPropertyOptional({
    type: String,
    maxLength: 10,
    format: "date",
    description:
      "Inclusive available-period bound. Supply both from/to; span at most 36,600 days.",
  })
  from?: string;
  @ApiPropertyOptional({
    type: String,
    maxLength: 10,
    format: "date",
    description: "Exclusive available-period bound; supply together with from.",
  })
  to?: string;
}
export class ObservationQuery {
  @ApiProperty({
    format: "date",
    description:
      "Inclusive period-start bound; to is exclusive; maximum span 36,600 days.",
  })
  from!: string;
  @ApiProperty({ format: "date", description: "Exclusive period-start bound." })
  to!: string;
  @ApiPropertyOptional({
    type: "integer",
    minimum: 1,
    maximum: 10000,
    default: 1000,
  })
  limit?: number;
  @ApiPropertyOptional({
    maxLength: 4096,
    description:
      "Opaque cursor; retain from/to and selection filters. Pins cutoff and identity watermark.",
  })
  cursor?: string;
  @ApiPropertyOptional({
    format: "date-time",
    description:
      "Inclusive recorded ingestion-time cutoff (UTC/explicit offset; up to microseconds), not official release history. Mutually exclusive with exact selectors.",
  })
  asOf?: string;
  @ApiPropertyOptional({
    type: "integer",
    minimum: 1,
    maximum: 2147483647,
    description:
      "Exact revision ordinal for each period; mutually exclusive with asOf/sourceVintage.",
  })
  revisionNo?: number;
  @ApiPropertyOptional({
    maxLength: 200,
    description:
      "Exact stored source-vintage identifier; may identify a single period, not a dataset-wide release.",
  })
  sourceVintage?: string;
}
