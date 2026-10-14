import {
  Controller,
  Get,
  Inject,
  ServiceUnavailableException,
} from "@nestjs/common";
import {
  ApiExtraModels,
  getSchemaPath,
  ApiOkResponse,
  ApiProperty,
  ApiPropertyOptional,
  ApiServiceUnavailableResponse,
  ApiTags,
} from "@nestjs/swagger";
import { DatabaseService } from "./database.service";
export class HealthResponse {
  @ApiProperty({ enum: ["ok"], required: true })
  status!: "ok";
}
export class ProblemResponse {
  @ApiProperty() type!: string;
  @ApiProperty() title!: string;
  @ApiProperty({ type: "integer" }) status!: number;
  @ApiPropertyOptional({ type: String }) code?: string;
  @ApiPropertyOptional({ type: String }) detail?: string;
}
@ApiExtraModels(ProblemResponse)
@ApiTags("Operations")
@Controller("health")
export class HealthController {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
  ) {}
  @Get()
  @ApiOkResponse({
    type: HealthResponse,
    description: "API and PostgreSQL are ready",
  })
  @ApiServiceUnavailableResponse({
    description: "PostgreSQL is unavailable",
    content: {
      "application/problem+json": {
        schema: { $ref: getSchemaPath(ProblemResponse) },
      },
    },
  })
  async health(): Promise<HealthResponse> {
    try {
      await this.database.ready();
    } catch {
      throw new ServiceUnavailableException();
    }
    return { status: "ok" };
  }
}
