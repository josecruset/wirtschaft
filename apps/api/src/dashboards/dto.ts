import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { ComparisonRequestDto, ComparisonResponseDto } from "../analysis/dto";
export class LayoutDto {
  @ApiProperty({ minimum: 0, maximum: 11 }) x!: number;
  @ApiProperty({ minimum: 0, maximum: 100 }) y!: number;
  @ApiProperty({ minimum: 1, maximum: 12 }) w!: number;
  @ApiProperty({ minimum: 1, maximum: 12 }) h!: number;
}
export class DashboardTileInputDto {
  @ApiProperty({ format: "uuid" }) id!: string;
  @ApiProperty({ minLength: 1, maxLength: 120 }) title!: string;
  @ApiProperty({ enum: ["line", "table"] }) chartType!: "line" | "table";
  @ApiProperty({ type: () => LayoutDto }) layout!: LayoutDto;
  @ApiProperty({ type: () => ComparisonRequestDto })
  request!: ComparisonRequestDto;
  @ApiPropertyOptional({
    format: "uuid",
    description:
      "Existing tile evidence only; omit when changing comparison parameters. Layout/title changes retain the original manifest.",
  })
  manifestId?: string;
}
export class SaveDashboardDto {
  @ApiProperty({ minLength: 1, maxLength: 120 }) title!: string;
  @ApiProperty({ maxLength: 1000 }) description!: string;
  @ApiProperty({
    type: () => DashboardTileInputDto,
    isArray: true,
    maxItems: 8,
  })
  charts!: DashboardTileInputDto[];
}
export class CreateDashboardDto {
  @ApiProperty({ minLength: 1, maxLength: 120 }) title!: string;
}
export class DashboardTileDto extends DashboardTileInputDto {
  @ApiProperty({ enum: ["available", "unavailable"] }) state!: string;
  @ApiPropertyOptional({ pattern: "^[0-9a-f]{64}$" }) checksum?: string;
  @ApiPropertyOptional({
    type: () => ComparisonResponseDto,
    description:
      "Exact pinned result only when current publication/license/retraction rules permit it. No latest/asOf fallback.",
  })
  result?: ComparisonResponseDto;
}
export class DashboardDto {
  @ApiProperty({ format: "uuid" }) id!: string;
  @ApiProperty({ minimum: 1 }) version!: number;
  @ApiProperty({ minimum: 1, maximum: 50 }) revisionNo!: number;
  @ApiProperty({ maxLength: 120 }) title!: string;
  @ApiProperty({ maxLength: 1000 }) description!: string;
  @ApiProperty({ type: () => DashboardTileDto, isArray: true, maxItems: 8 })
  charts!: DashboardTileDto[];
  @ApiProperty({ enum: ["private", "public"] }) visibility!: string;
  @ApiProperty({ type: Number, nullable: true }) publishedRevisionNo!:
    number | null;
}
export class DashboardSummaryDto {
  @ApiProperty({ format: "uuid" }) id!: string;
  @ApiProperty() title!: string;
  @ApiProperty() version!: number;
  @ApiProperty() revisionNo!: number;
  @ApiProperty({ enum: ["private", "public"] }) visibility!: string;
}
export class DashboardUsageDto {
  @ApiProperty() dashboards!: number;
  @ApiProperty() archivedDashboards!: number;
  @ApiProperty({ enum: [1000] }) dashboardHistoryLimit!: number;
  @ApiProperty({ enum: [10] }) dashboardLimit!: number;
  @ApiProperty() manifests!: number;
  @ApiProperty({ enum: [20] }) manifestLimit!: number;
  @ApiProperty() manifestBytes!: number;
  @ApiProperty({ enum: [8388608] }) manifestByteLimit!: number;
  @ApiProperty({ enum: [50] }) revisionLimit!: number;
  @ApiProperty({ enum: [8] }) chartLimit!: number;
}
export class DashboardListDto {
  @ApiProperty({ type: () => DashboardSummaryDto, isArray: true, maxItems: 10 })
  items!: DashboardSummaryDto[];
  @ApiProperty({ type: () => DashboardUsageDto }) usage!: DashboardUsageDto;
}
export class DashboardRevisionDto {
  @ApiProperty() revisionNo!: number;
  @ApiProperty({ format: "date-time" }) savedAt!: string;
  @ApiProperty() title!: string;
}
export class DashboardRevisionsDto {
  @ApiProperty({
    type: () => DashboardRevisionDto,
    isArray: true,
    maxItems: 50,
  })
  items!: DashboardRevisionDto[];
}
export class PublishDashboardDto {
  @ApiProperty({ enum: ["private", "public"] }) visibility!: string;
  @ApiProperty({ minimum: 1, maximum: 50 }) revisionNo!: number;
}
export class CreateShareDto {
  @ApiProperty({ minimum: 1, maximum: 50 }) revisionNo!: number;
  @ApiProperty({ minimum: 1, maximum: 30 }) days!: number;
}
export class ShareDto {
  @ApiProperty({ format: "uuid" }) id!: string;
  @ApiProperty() revisionNo!: number;
  @ApiProperty({ format: "date-time" }) expiresAt!: string;
  @ApiProperty({ type: String, format: "date-time", nullable: true })
  revokedAt!: string | null;
}
export class SharesDto {
  @ApiProperty({ type: () => ShareDto, isArray: true, maxItems: 50 })
  items!: ShareDto[];
}
export class CreatedShareDto {
  @ApiProperty({ format: "uuid" }) id!: string;
  @ApiProperty() version!: number;
  @ApiProperty() revisionNo!: number;
  @ApiProperty({
    minLength: 43,
    maxLength: 43,
    pattern: "^[A-Za-z0-9_-]{43}$",
    description:
      "One-time response only; 32 random bytes. Use fragment links, never URL paths/query strings/logs. Digest only at rest.",
  })
  token!: string;
}
export class ResolveShareDto {
  @ApiProperty({ minLength: 43, maxLength: 43, pattern: "^[A-Za-z0-9_-]{43}$" })
  token!: string;
}
export class SharedTileDto {
  @ApiProperty() title!: string;
  @ApiProperty({ enum: ["line", "table"] }) chartType!: string;
  @ApiProperty({ type: () => LayoutDto }) layout!: LayoutDto;
  @ApiProperty({ enum: ["available", "unavailable"] }) state!: string;
  @ApiPropertyOptional({ type: () => ComparisonResponseDto })
  result?: ComparisonResponseDto;
}
export class SharedDashboardDto {
  @ApiProperty() title!: string;
  @ApiProperty() description!: string;
  @ApiProperty() revisionNo!: number;
  @ApiProperty({ type: () => SharedTileDto, isArray: true, maxItems: 8 })
  charts!: SharedTileDto[];
}
