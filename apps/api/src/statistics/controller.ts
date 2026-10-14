import {
  applyDecorators,
  Controller,
  Get,
  Inject,
  Param,
  Query,
} from "@nestjs/common";
import {
  ApiExtraModels,
  ApiOperation,
  ApiQuery,
  ApiResponse,
  ApiParam,
  ApiTags,
  getSchemaPath,
} from "@nestjs/swagger";
import { ProblemResponse } from "../health.controller";
import { StatisticsService } from "./service";
import { parseQuery, uuid, type Kind } from "./query";
import {
  IndicatorPage,
  RegionPage,
  SourcePage,
  DatasetPage,
  SeriesPage,
  ObservationsResponseDto,
  IndicatorQuery,
  RegionQuery,
  SourceQuery,
  DatasetQuery,
  SeriesQuery,
  ObservationQuery,
} from "./dto";
function queryParameters(query: () => unknown) {
  const prototype = (query() as { prototype: object }).prototype;
  const names: string[] =
    Reflect.getMetadata("swagger/apiModelPropertiesArray", prototype) ?? [];
  return names.map((name) => {
    const key = name.slice(1);
    const metadata = Reflect.getMetadata(
      "swagger/apiModelProperties",
      prototype,
      key,
    );
    return ApiQuery({
      ...metadata,
      name: key,
      required: metadata.required ?? true,
    });
  });
}
function docs(
  response: () => unknown,
  query: () => unknown,
  operationId: string,
) {
  return applyDecorators(
    ApiExtraModels(ProblemResponse),
    ApiOperation({ operationId }),
    ...queryParameters(query),
    ApiResponse({
      status: 200,
      type: response() as never,
      headers: {
        "Cache-Control": {
          schema: { type: "string", enum: ["no-store"] },
          description: "Publication-aware responses are not cached",
        },
      },
    }),
    ...[400, 404, 429, 500, 503].map((status) =>
      ApiResponse({
        status,
        headers: {
          "Cache-Control": { schema: { type: "string", enum: ["no-store"] } },
          ...(status === 429
            ? {
                "Retry-After": {
                  schema: { type: "integer", minimum: 1 },
                  description: "Seconds until retry may be attempted",
                },
              }
            : {}),
        },
        description: {
          400: "Invalid/unknown query, cursor, UUID or period",
          404: "Series absent or unpublished (identical response)",
          429: "Global per-process statistics capacity or concurrency limit exceeded (not a per-client quota)",
          503: "Database unavailable or unsafe public-role configuration",
          500: "Sanitized unexpected internal failure",
        }[status],
        content: {
          "application/problem+json": {
            schema: { $ref: getSchemaPath(ProblemResponse) },
          },
        },
      }),
    ),
  );
}
@ApiTags("Public statistics")
@Controller()
export class StatisticsController {
  constructor(
    @Inject(StatisticsService) private readonly statistics: StatisticsService,
  ) {}
  private list(
    kind: Exclude<Kind, "observations">,
    query: Record<string, unknown>,
  ) {
    return this.statistics.catalog(kind, parseQuery(kind, query));
  }
  @Get("indicators")
  @docs(() => IndicatorPage, () => IndicatorQuery, "list_indicators")
  indicators(@Query() q: Record<string, unknown>) {
    return this.list("indicators", q);
  }
  @Get("regions")
  @docs(() => RegionPage, () => RegionQuery, "list_regions")
  regions(@Query() q: Record<string, unknown>) {
    return this.list("regions", q);
  }
  @Get("sources")
  @docs(() => SourcePage, () => SourceQuery, "list_sources")
  sources(@Query() q: Record<string, unknown>) {
    return this.list("sources", q);
  }
  @Get("datasets")
  @docs(() => DatasetPage, () => DatasetQuery, "list_datasets")
  datasets(@Query() q: Record<string, unknown>) {
    return this.list("datasets", q);
  }
  @Get("series")
  @docs(() => SeriesPage, () => SeriesQuery, "list_series")
  series(@Query() q: Record<string, unknown>) {
    return this.list("series", q);
  }
  @Get("series/:seriesId/observations")
  @ApiParam({ name: "seriesId", format: "uuid" })
  @docs(
    () => ObservationsResponseDto,
    () => ObservationQuery,
    "get_observations_for_series",
  )
  observations(
    @Param("seriesId") id: string,
    @Query() q: Record<string, unknown>,
  ) {
    return this.statistics.observations(
      uuid(id),
      parseQuery("observations", q),
    );
  }
}
