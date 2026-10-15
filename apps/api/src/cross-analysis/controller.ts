import {
  applyDecorators,
  Body,
  Controller,
  HttpCode,
  Inject,
  Post,
  Req,
  UnsupportedMediaTypeException,
} from "@nestjs/common";
import { ApiBody, ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { type AuthRequest } from "../auth/service";
import { invalid } from "../statistics/query";
import { CrossAnalysisService } from "./service";
@ApiTags("Public analysis")
@Controller("analysis")
export class CrossAnalysisController {
  constructor(
    @Inject(CrossAnalysisService)
    private readonly service: CrossAnalysisService,
  ) {}
  @Post("explore")
  @HttpCode(200)
  @ApiOperation({
    operationId: "explore_cross_domain",
    description:
      "Explicit cross-domain overlay, dual axes and scatter. 2–8 inputs; owner-session/Origin/CSRF required for exact private formula versions. Shared axis requires compatible dimensions; reviewed flows may sum, stocks use end-period; rates/indices cannot aggregate without weights. No interpolation, FX or regional aggregation. ±12 target calendar periods lag x(t), y(t+lag), pairwise complete Pearson. 3660 days, 2000 periods, 8000 observations, 128000 analysis work; 30 captures/min and 2 concurrent shared with dashboard captures. Original compare/correlation unchanged. No-store, 16 KiB JSON.",
  })
  @ApiBody({ schema: { $ref: "#/components/schemas/AnalysisRequest" } })
  @ApiResponse({
    status: 200,
    schema: { $ref: "#/components/schemas/AnalysisResult" },
  })
  @applyDecorators(
    ...[400, 401, 403, 404, 413, 415, 422, 429, 500, 503].map((status) =>
      ApiResponse({
        status,
        description:
          "Bounded computation, incompatible semantics or inaccessible data; generic missing/foreign response",
        headers: {
          "Cache-Control": { schema: { type: "string", enum: ["no-store"] } },
          ...(status === 429
            ? { "Retry-After": { schema: { type: "integer", minimum: 1 } } }
            : {}),
        },
        content: {
          "application/problem+json": {
            schema: { $ref: "#/components/schemas/ProblemResponse" },
          },
        },
      }),
    ),
  )
  explore(@Body() raw: unknown, @Req() r: AuthRequest) {
    if (
      !/^application\/json(?:\s*;|$)/i.test(
        String(r.headers["content-type"] ?? ""),
      )
    )
      throw new UnsupportedMediaTypeException();
    if (r.query && Object.keys(r.query).length) invalid();
    return this.service.preview(r, raw);
  }
}
