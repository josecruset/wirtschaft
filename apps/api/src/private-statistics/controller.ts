import { Controller, Get, Inject, Req, Res } from "@nestjs/common";
import {
  ApiCookieAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from "@nestjs/swagger";
import type { AuthRequest } from "../auth/service";
import { PrivateStatisticsDto } from "./dto";
import { PrivateStatisticsService } from "./service";
@ApiTags("Private statistics")
@Controller("private/statistics")
export class PrivateStatisticsController {
  constructor(
    @Inject(PrivateStatisticsService)
    private readonly service: PrivateStatisticsService,
  ) {}
  @Get()
  @ApiCookieAuth("browserSession")
  @ApiOperation({
    operationId: "read_private_statistics",
    description:
      "Protected operator-provisioned personal ifo snapshot. Exact verified owner UUID and current active session required on every read. Never part of public catalog, manifests, formulas, dashboards or sharing. PMI entries are metadata only: blocked, no observations. Missing configuration or foreign owner returns 404. No query parameters. No-store, independent 60 requests/min capacity.",
  })
  @ApiResponse({
    status: 200,
    type: PrivateStatisticsDto,
    headers: {
      "Cache-Control": { schema: { type: "string", enum: ["no-store"] } },
    },
  })
  @ApiResponse({ status: 401, description: "No active verified session" })
  @ApiResponse({ status: 403, description: "Invalid Host" })
  @ApiResponse({
    status: 404,
    description: "Missing or inaccessible private snapshot",
  })
  @ApiResponse({
    status: 400,
    description: "Query parameters are not accepted",
  })
  @ApiResponse({ status: 429, description: "Private request budget exhausted" })
  read(
    @Req() request: AuthRequest,
    @Res({ passthrough: true })
    response: { setHeader: (name: string, value: string) => unknown },
  ) {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Vary", "Cookie");
    return this.service.read(request);
  }
}
