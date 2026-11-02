import { ApiProperty } from "@nestjs/swagger";
export class PrivatePointDto {
  @ApiProperty({ type: String, pattern: "^[0-9]{4}-(0[1-9]|1[0-2])$" })
  month!: string;
  @ApiProperty({
    type: String,
    description: "Original decimal text; never rounded in storage.",
  })
  value!: string;
}
export class PrivateSourceDto {
  @ApiProperty({ type: String }) file!: string;
  @ApiProperty({ type: String, format: "uri" }) url!: string;
  @ApiProperty({ type: String, pattern: "^[a-f0-9]{64}$" }) sha256!: string;
}
export class PrivateSeriesDto {
  @ApiProperty({ type: String }) name!: string;
  @ApiProperty({ type: String }) unit!: string;
  @ApiProperty({ enum: ["climate", "sectors", "employment", "exports"] })
  group!: string;
  @ApiProperty({ type: String }) sheet!: string;
  @ApiProperty({ type: Number }) column!: number;
  @ApiProperty({ type: String, format: "uri" }) source!: string;
  @ApiProperty({ type: [PrivatePointDto] }) data!: PrivatePointDto[];
}
export class BlockedPrivateSeriesDto {
  @ApiProperty({ type: String }) name!: string;
  @ApiProperty({ type: String }) provider!: string;
  @ApiProperty({ enum: ["blocked_rights"] }) status!: "blocked_rights";
  @ApiProperty({ type: Boolean, enum: [false] }) imported!: false;
  @ApiProperty({ type: Boolean, enum: [false] }) enabled!: false;
  @ApiProperty({ type: String, format: "uri" }) source!: string;
}
export class PrivateStatisticsDto {
  @ApiProperty({ type: String }) publisher!: string;
  @ApiProperty({ type: String }) fileVintage!: string;
  @ApiProperty({ type: String, format: "date-time" }) retrievedAt!: string;
  @ApiProperty({ type: String }) purpose!: string;
  @ApiProperty({ type: String }) snapshotSha256!: string;
  @ApiProperty({ type: [PrivateSourceDto] }) sources!: PrivateSourceDto[];
  @ApiProperty({ type: [PrivateSeriesDto] }) series!: PrivateSeriesDto[];
  @ApiProperty({ type: [BlockedPrivateSeriesDto] })
  blocked!: BlockedPrivateSeriesDto[];
}
