import {
  applyDecorators,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
  Req,
  Res,
  StreamableFile,
  UnsupportedMediaTypeException,
} from "@nestjs/common";
import {
  ApiBody,
  ApiCookieAuth,
  ApiExtraModels,
  ApiHeader,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from "@nestjs/swagger";
import { ProblemResponse } from "../health.controller";
import { AuthService, type AuthRequest } from "../auth/service";
import { uuid } from "../statistics/query";
import { DashboardService } from "./service";
import { integer, label, object, version } from "./model";
import * as D from "./dto";
function docs(
  operationId: string,
  output: () => unknown,
  input?: () => unknown,
  mutation = false,
  anonymous = false,
) {
  return applyDecorators(
    ...(![
      "list_dashboards",
      "create_dashboard",
      "resolve_dashboard_share",
    ].includes(operationId)
      ? [ApiParam({ name: "id", format: "uuid", required: true })]
      : []),
    ...(operationId === "get_dashboard_revision"
      ? [
          ApiParam({
            name: "revisionNo",
            required: true,
            schema: { type: "integer", minimum: 1, maximum: 50 },
          }),
        ]
      : []),
    ...(operationId === "revoke_dashboard_share"
      ? [ApiParam({ name: "shareId", format: "uuid", required: true })]
      : []),
    ApiOperation({
      operationId,
      description:
        "Owner-scoped dashboards, immutable bounded revisions and pinned manifests. Private by default. Shares/public reads are read-only, explicitly reviewed revision snapshots, redacted and no-store. Independent process quota 240 reads/min, 60 writes/min, 120 share reads/min, 2 concurrent. Storage: 10 retained dashboards, 8 charts, 50 revisions/dashboard, 20 immutable manifests/owner (8 MiB each), 5 live/50 lifetime shares/dashboard. Strict JSON 16 KiB; exact Host and mutations require Origin/session CSRF. Conflicts/quota do not partially save.",
    }),
    ...(anonymous ? [] : [ApiCookieAuth("browserSession")]),
    ...(input
      ? [
          input() === Object
            ? ApiBody({
                schema: { type: "object", additionalProperties: false },
              })
            : ApiBody({ type: input() as never }),
        ]
      : []),
    ...(mutation
      ? [
          ApiHeader({
            name: "If-Match",
            required: true,
            schema: { type: "string", pattern: '^"[1-9][0-9]*"$' },
            description:
              "Current dashboard version as quoted ETag. Stale versions return 409.",
          }),
          ApiHeader({ name: "X-CSRF-Token", required: true }),
        ]
      : []),
    ApiResponse({
      status: 200,
      type: output() as never,
      headers: {
        "Cache-Control": { schema: { type: "string", enum: ["no-store"] } },
        ETag: {
          schema: { type: "string" },
          description: "Owner document version (where applicable).",
        },
      },
    }),
    ...[400, 401, 403, 404, 409, 413, 415, 429, 500, 503].map((status) =>
      ApiResponse({
        status,
        description:
          status === 409
            ? "Stale version or bounded storage/evidence unavailable; no partial writes"
            : status === 404
              ? "Uniform inaccessible/missing resource"
              : status === 429
                ? "Independent private/share budget; Retry-After"
                : "Sanitized problem",
        content: {
          "application/problem+json": {
            schema: { $ref: getSchemaPath(ProblemResponse) },
          },
        },
      }),
    ),
  );
}
type Response = { setHeader: (name: string, value: string) => unknown };
@ApiTags("Dashboards")
@ApiExtraModels(ProblemResponse)
@Controller("dashboards")
export class DashboardController {
  constructor(
    @Inject(DashboardService) private readonly service: DashboardService,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}
  private check(r: AuthRequest, mutation = false) {
    if (mutation) {
      this.auth.boundary(r, true);
      if (
        !/^application\/json(?:\s*;|$)/i.test(
          String(r.headers["content-type"] ?? ""),
        )
      )
        throw new UnsupportedMediaTypeException();
    }
  }
  private etag<T>(doc: T, res: Response): T {
    const v = (doc as { version?: number }).version;
    if (v) res.setHeader("ETag", `"${v}"`);
    return doc;
  }
  @Get()
  @docs("list_dashboards", () => D.DashboardListDto)
  list(@Req() r: AuthRequest) {
    return this.service.owner(r, "list");
  }
  @Post()
  @ApiHeader({
    name: "X-CSRF-Token",
    required: true,
    description: "Session-bound CSRF; exact Origin required for creation.",
  })
  @HttpCode(200)
  @docs("create_dashboard", () => D.DashboardDto, () => D.CreateDashboardDto)
  create(
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    this.check(r, true);
    const body = object(b, ["title"]);
    return this.service
      .owner(r, "create", null, null, { title: label(body.title) })
      .then((d) => this.etag(d, res));
  }
  @Get(":id")
  @ApiParam({ name: "id", format: "uuid" })
  @docs("get_dashboard", () => D.DashboardDto)
  get(
    @Param("id") id: string,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.service
      .owner(r, "get", uuid(id))
      .then((d) => this.etag(d, res));
  }
  @Put(":id")
  @docs("save_dashboard", () => D.DashboardDto, () => D.SaveDashboardDto, true)
  save(
    @Param("id") id: string,
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    this.check(r, true);
    return this.service
      .save(r, uuid(id), version(r.headers["if-match"]), b)
      .then((d) => this.etag(d, res));
  }
  @Delete(":id")
  @docs("delete_dashboard", () => D.DashboardDto, () => Object, true)
  remove(@Param("id") id: string, @Body() b: unknown, @Req() r: AuthRequest) {
    this.check(r, true);
    object(b, []);
    return this.service.owner(
      r,
      "delete",
      uuid(id),
      version(r.headers["if-match"]),
    );
  }
  @Get(":id/revisions")
  @docs("list_dashboard_revisions", () => D.DashboardRevisionsDto)
  revisions(@Param("id") id: string, @Req() r: AuthRequest) {
    return this.service.owner(r, "revisions", uuid(id));
  }
  @Get(":id/revisions/:revisionNo")
  @docs("get_dashboard_revision", () => D.DashboardDto)
  revision(
    @Param("id") id: string,
    @Param("revisionNo") n: string,
    @Req() r: AuthRequest,
  ) {
    return this.service.owner(r, "get", uuid(id), null, {
      revisionNo: integer(Number(n), 1, 50),
    });
  }
  @Post(":id/exports")
  @HttpCode(200)
  @ApiCookieAuth("browserSession")
  @ApiParam({ name: "id", format: "uuid" })
  @ApiHeader({ name: "X-CSRF-Token", required: true })
  @ApiOperation({
    operationId: "export_dashboard_chart",
    description:
      "Owner-only exact pinned chart/revision export. Display rows use the explicitly selected offset/limit; evidence rows include all original observations (including lag/baseline), gaps, provenance, formula versions and algorithm. No latest fallback. Max 2 MiB, 18000 records, 32767 chars/cell. CSV spreadsheet triggers receive a documented literal apostrophe; import value columns as text. XLSX contains only explicit text cells, no executable formulas, macros or external relationships. Existing private quota, Origin and session CSRF apply.",
  })
  @ApiBody({
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["revisionNo", "chartId", "format", "offset", "limit"],
      properties: {
        revisionNo: { type: "integer", minimum: 1, maximum: 50 },
        chartId: { type: "string", format: "uuid" },
        format: { type: "string", enum: ["csv", "xlsx"] },
        offset: { type: "integer", minimum: 0, maximum: 1999 },
        limit: { type: "integer", minimum: 1, maximum: 2000 },
      },
    },
  })
  @ApiResponse({
    status: 200,
    description:
      "Download; no-store; attachment filename contains no user data",
    content: {
      "text/csv": { schema: { type: "string", format: "binary" } },
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": {
        schema: { type: "string", format: "binary" },
      },
    },
  })
  @ApiResponse({
    status: 404,
    description: "Missing/foreign/unavailable chart or revision",
  })
  @ApiResponse({ status: 413, description: "Export byte/cell budget exceeded" })
  @applyDecorators(
    ...[400, 401, 403, 415, 429, 500, 503].map((status) =>
      ApiResponse({
        status,
        description:
          "Sanitized problem; owner session, Origin, CSRF and private capacity required",
        headers: {
          "Cache-Control": { schema: { type: "string", enum: ["no-store"] } },
          ...(status === 429
            ? { "Retry-After": { schema: { type: "integer", minimum: 1 } } }
            : {}),
        },
        content: {
          "application/problem+json": {
            schema: { $ref: getSchemaPath(ProblemResponse) },
          },
        },
      }),
    ),
  )
  async export(
    @Param("id") id: string,
    @Body() raw: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    this.check(r, true);
    const b = object(raw, [
      "revisionNo",
      "chartId",
      "format",
      "offset",
      "limit",
    ]);
    if (b.format !== "csv" && b.format !== "xlsx") object(null, []);
    const format = b.format as "csv" | "xlsx";
    const bytes = await this.service.export(
      r,
      uuid(id),
      integer(b.revisionNo, 1, 50),
      uuid(String(b.chartId)),
      format,
      integer(b.offset, 0, 1999),
      integer(b.limit, 1, 2000),
    );
    res.setHeader(
      "Content-Type",
      format === "csv"
        ? "text/csv; charset=utf-8"
        : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="wirtschaft-pinned.${format}"`,
    );
    res.setHeader("Cache-Control", "no-store");
    return new StreamableFile(bytes);
  }
  @Post(":id/publication")
  @HttpCode(200)
  @docs(
    "publish_dashboard",
    () => D.DashboardDto,
    () => D.PublishDashboardDto,
    true,
  )
  publish(@Param("id") id: string, @Body() b: unknown, @Req() r: AuthRequest) {
    this.check(r, true);
    const a = object(b, ["visibility", "revisionNo"]);
    if (!["private", "public"].includes(String(a.visibility)))
      integer(null, 1, 1);
    return this.service.owner(
      r,
      "publish",
      uuid(id),
      version(r.headers["if-match"]),
      { visibility: a.visibility, revisionNo: integer(a.revisionNo, 1, 50) },
    );
  }
  @Get(":id/shares")
  @docs("list_dashboard_shares", () => D.SharesDto)
  shares(@Param("id") id: string, @Req() r: AuthRequest) {
    return this.service.owner(r, "shares", uuid(id));
  }
  @Post(":id/shares")
  @HttpCode(200)
  @docs(
    "create_dashboard_share",
    () => D.CreatedShareDto,
    () => D.CreateShareDto,
    true,
  )
  share(@Param("id") id: string, @Body() b: unknown, @Req() r: AuthRequest) {
    this.check(r, true);
    const a = object(b, ["revisionNo", "days"]);
    return this.service.share(
      r,
      uuid(id),
      version(r.headers["if-match"]),
      integer(a.revisionNo, 1, 50),
      integer(a.days, 1, 30),
    );
  }
  @Delete(":id/shares/:shareId")
  @docs("revoke_dashboard_share", () => D.DashboardDto, () => Object, true)
  revoke(
    @Param("id") id: string,
    @Param("shareId") sid: string,
    @Body() b: unknown,
    @Req() r: AuthRequest,
  ) {
    this.check(r, true);
    object(b, []);
    return this.service.owner(
      r,
      "revoke",
      uuid(id),
      version(r.headers["if-match"]),
      { shareId: uuid(sid) },
    );
  }
}
@ApiTags("Sharing")
@ApiExtraModels(ProblemResponse)
@Controller()
export class DashboardReadController {
  constructor(
    @Inject(DashboardService) private readonly service: DashboardService,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}
  @Post("shares/resolve")
  @HttpCode(200)
  @docs(
    "resolve_dashboard_share",
    () => D.SharedDashboardDto,
    () => D.ResolveShareDto,
    false,
    true,
  )
  resolve(@Body() b: unknown, @Req() r: AuthRequest) {
    this.auth.boundary(r, true);
    if (
      !/^application\/json(?:\s*;|$)/i.test(
        String(r.headers["content-type"] ?? ""),
      )
    )
      throw new UnsupportedMediaTypeException();
    const a = object(b, ["token"]);
    return this.service.publicRead(String(a.token), null);
  }
  @Get("public/dashboards/:id")
  @docs(
    "read_public_dashboard",
    () => D.SharedDashboardDto,
    undefined,
    false,
    true,
  )
  read(@Param("id") id: string, @Req() r: AuthRequest) {
    this.auth.boundary(r, false);
    return this.service.publicRead(null, uuid(id));
  }
}
