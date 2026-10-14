import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Inject,
  Post,
  Query,
  UnsupportedMediaTypeException,
} from "@nestjs/common";
import {
  ApiBody,
  ApiConsumes,
  ApiExtraModels,
  ApiOperation,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from "@nestjs/swagger";
import { ProblemResponse } from "../health.controller";
import { StatisticsService } from "../statistics/service";
import { invalid } from "../statistics/query";
import { alignComparison, parseComparison } from "./model";
import { ComparisonRequestDto, ComparisonResponseDto } from "./dto";
@ApiTags("Public analysis")
@ApiExtraModels(ProblemResponse)
@Controller("analysis")
export class ComparisonController {
  constructor(
    @Inject(StatisticsService) private readonly statistics: StatisticsService,
  ) {}
  @Post("compare")
  @HttpCode(200)
  @ApiConsumes("application/json")
  @ApiOperation({
    operationId: "compare_public_series",
    description:
      "Anonymous, read-only, atomic comparison. Same indicator definition, method, unit, calendar and adjustment required; level indices need equal known bases. Only compatible index levels may be reindexed. No resampling/zero-fill, arbitrary expressions or persistence. Shares the global 1,200/min and 8-concurrent statistics budgets.",
  })
  @ApiBody({
    type: ComparisonRequestDto,
    description:
      "Strict JSON object, maximum 16 KiB decoded body; no unknown fields or query parameters.",
  })
  @ApiResponse({
    status: 200,
    type: ComparisonResponseDto,
    headers: {
      "Cache-Control": { schema: { type: "string", enum: ["no-store"] } },
    },
  })
  @ApiResponse({
    status: 400,
    headers: {
      "Cache-Control": { schema: { type: "string", enum: ["no-store"] } },
    },
    description:
      "Invalid body, selections, dates or excessive computation (no partial results)",
    content: {
      "application/problem+json": {
        schema: { $ref: getSchemaPath(ProblemResponse) },
      },
    },
  })
  @ApiResponse({
    status: 404,
    headers: {
      "Cache-Control": { schema: { type: "string", enum: ["no-store"] } },
    },
    description:
      "Any series absent or unpublished; identical response without disclosing which ID",
    content: {
      "application/problem+json": {
        schema: { $ref: getSchemaPath(ProblemResponse) },
      },
    },
  })
  @ApiResponse({
    status: 413,
    headers: {
      "Cache-Control": { schema: { type: "string", enum: ["no-store"] } },
    },
    description: "JSON body exceeds 16 KiB",
    content: {
      "application/problem+json": {
        schema: { $ref: getSchemaPath(ProblemResponse) },
      },
    },
  })
  @ApiResponse({
    status: 415,
    headers: {
      "Cache-Control": { schema: { type: "string", enum: ["no-store"] } },
    },
    description: "Unsupported JSON media type/encoding",
    content: {
      "application/problem+json": {
        schema: { $ref: getSchemaPath(ProblemResponse) },
      },
    },
  })
  @ApiResponse({
    status: 422,
    headers: {
      "Cache-Control": { schema: { type: "string", enum: ["no-store"] } },
    },
    description:
      "Incompatible definitions/calendar/units/index base or invalid baseline; safe code/detail explain rejection",
    content: {
      "application/problem+json": {
        schema: { $ref: getSchemaPath(ProblemResponse) },
      },
    },
  })
  @ApiResponse({
    status: 429,
    headers: {
      "Cache-Control": { schema: { type: "string", enum: ["no-store"] } },
      "Retry-After": { schema: { type: "integer", minimum: 1 } },
    },
    description: "Shared global process capacity/concurrency exceeded",
    content: {
      "application/problem+json": {
        schema: { $ref: getSchemaPath(ProblemResponse) },
      },
    },
  })
  @ApiResponse({
    status: 500,
    headers: {
      "Cache-Control": { schema: { type: "string", enum: ["no-store"] } },
    },
    description: "Sanitized unexpected error",
    content: {
      "application/problem+json": {
        schema: { $ref: getSchemaPath(ProblemResponse) },
      },
    },
  })
  @ApiResponse({
    status: 503,
    headers: {
      "Cache-Control": { schema: { type: "string", enum: ["no-store"] } },
    },
    description: "Database unavailable or unsafe restricted role",
    content: {
      "application/problem+json": {
        schema: { $ref: getSchemaPath(ProblemResponse) },
      },
    },
  })
  async compare(
    @Body() body: unknown,
    @Headers("content-type") contentType: string | undefined,
    @Query() query: Record<string, unknown>,
  ) {
    if (!/^application\/json(?:\s*;|$)/i.test(contentType ?? ""))
      throw new UnsupportedMediaTypeException();
    if (Object.keys(query).length) invalid();
    const request = parseComparison(body);
    const result = await this.statistics.comparisonInputs(
      request.series,
      request,
    );
    return alignComparison(request, result.inputs, result.snapshotAt);
  }
}
