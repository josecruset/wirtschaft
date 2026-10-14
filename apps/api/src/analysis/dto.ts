import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { ObservationDto, SeriesDto } from "../statistics/dto";
export class ComparisonSelectionDto {
  @ApiProperty({ type: String, format: "uuid" }) seriesId!: string;
  @ApiPropertyOptional({
    type: "integer",
    minimum: 1,
    maximum: 2147483647,
    description:
      "Exact retained revision ordinal; exclusive with sourceVintage and global asOf.",
  })
  revisionNo?: number;
  @ApiPropertyOptional({
    type: String,
    minLength: 1,
    maxLength: 200,
    description:
      "Exact retained source vintage, not an official whole-release identifier; exclusive with revisionNo/asOf.",
  })
  sourceVintage?: string;
}
export class ComparisonRequestDto {
  @ApiProperty({
    type: [ComparisonSelectionDto],
    minItems: 2,
    maxItems: 8,
    description:
      "Distinct public series in requested display order. No private IDs are disclosed.",
  })
  series!: ComparisonSelectionDto[];
  @ApiProperty({
    type: String,
    format: "date",
    description:
      "Inclusive period-start bound; at most 3,660 days, 2,000 aligned periods and 8,000 retrieved observations.",
  })
  from!: string;
  @ApiProperty({
    type: String,
    format: "date",
    description: "Exclusive period-start bound.",
  })
  to!: string;
  @ApiPropertyOptional({ enum: ["level", "index"], default: "level" })
  mode?: string;
  @ApiPropertyOptional({
    type: String,
    format: "date",
    description:
      "Required for index mode, forbidden for level. Exact baseline period-start within the window; positive index required for every series.",
  })
  basePeriod?: string;
  @ApiPropertyOptional({
    type: String,
    format: "date-time",
    description:
      "Shared inclusive DB-ingestion cutoff (max microseconds), not source publication or commit time and not an exact replay selector. Exclusive with per-series exact selectors.",
  })
  asOf?: string;
}
export class ComparisonSeriesDto {
  @ApiProperty({ type: SeriesDto }) metadata!: SeriesDto;
  @ApiProperty({
    type: ObservationDto,
    nullable: true,
    description:
      "Exact baseline observation and revision used for index transformation; null in level mode.",
  })
  baseline!: ObservationDto | null;
}
export class ComparisonValueDto {
  @ApiProperty({
    type: String,
    nullable: true,
    pattern: "^-?[0-9]{1,40}([.][0-9]{1,10})?$",
    description:
      "Exact original level or derived index decimal string (10 places, half-even). Null remains a gap.",
  })
  value!: string | null;
  @ApiProperty({
    type: ObservationDto,
    nullable: true,
    description:
      "Original observation including status, source and revision. Null means no retained observation for the canonical period; suppressed/retracted records stay explicit.",
  })
  observation!: ObservationDto | null;
}
export class ComparisonPeriodDto {
  @ApiProperty({ type: String, format: "date" }) periodStart!: string;
  @ApiProperty({ type: String, format: "date" }) periodEnd!: string;
  @ApiProperty({
    type: [ComparisonValueDto],
    minItems: 2,
    maxItems: 8,
    description:
      "Same order as series; missing values are never filled or interpolated.",
  })
  values!: ComparisonValueDto[];
}
export class ComparisonResponseDto {
  @ApiProperty({ enum: ["level", "index"] }) mode!: string;
  @ApiProperty({ type: String, format: "date" }) from!: string;
  @ApiProperty({ type: String, format: "date" }) to!: string;
  @ApiProperty({ type: String, nullable: true, format: "date" }) basePeriod!:
    string | null;
  @ApiProperty({ type: String }) unit!: string;
  @ApiProperty({
    type: String,
    format: "date-time",
    description:
      "Ingestion-time label under one repeatable-read MVCC snapshot. Timestamp alone cannot reproduce the exact committed row set later; exact replay requires a separately retained owner-scoped manifest. No comparison pagination/truncation.",
  })
  snapshotAt!: string;
  @ApiProperty({ enum: ["canonical-calendar-union"] }) alignment!: string;
  @ApiProperty({ type: [ComparisonSeriesDto], minItems: 2, maxItems: 8 })
  series!: ComparisonSeriesDto[];
  @ApiProperty({ type: [ComparisonPeriodDto], maxItems: 2000 })
  periods!: ComparisonPeriodDto[];
  @ApiProperty({ type: [String] }) warnings!: string[];
}
