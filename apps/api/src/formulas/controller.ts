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
  UnsupportedMediaTypeException,
} from "@nestjs/common";
import {
  ApiBody,
  ApiCookieAuth,
  ApiHeader,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from "@nestjs/swagger";
import { AuthService, type AuthRequest } from "../auth/service";
import { label, object, version } from "../dashboards/model";
import { uuid } from "../statistics/query";
import { parseFormula } from "./model";
import { FormulaService } from "./service";
const ref = (name: string) => ({ $ref: "#/components/schemas/" + name });
function docs(id: string, output: string, input?: string, match = false) {
  return applyDecorators(
    ApiCookieAuth("browserSession"),
    ApiOperation({
      operationId: id,
      description:
        "Private owner-scoped formula definitions and immutable versions. AST v1 only; 8 levels/64 nodes/version, 8 dependency versions, 8 public input series, 2000 periods/8000 observations, 128000 cell operations. Decimal precision 60, half-even at 10 places. No eval, dynamic SQL or interpolation. 20 retained formulas/owner and 20 versions/formula; deletion retains evidence. Sharing explicitly permits redacted pinned results only, never definitions. Independent process limits: 120 reads/30 writes per minute, 2 concurrent; no forwarded identities. No-store.",
    }),
    ...(input
      ? [
          ApiBody({ schema: ref(input) }),
          ApiHeader({ name: "X-CSRF-Token", required: true }),
        ]
      : []),
    ...(match
      ? [
          ApiHeader({
            name: "If-Match",
            required: true,
            schema: { type: "string", pattern: '^"[1-9][0-9]{0,9}"$' },
          }),
        ]
      : []),
    ApiResponse({
      status: 200,
      schema: ref(output),
      headers: {
        "Cache-Control": { schema: { type: "string", enum: ["no-store"] } },
      },
    }),
    ...[400, 401, 403, 404, 409, 413, 415, 422, 429, 500, 503].map((status) =>
      ApiResponse({
        status,
        headers: {
          "Cache-Control": { schema: { type: "string", enum: ["no-store"] } },
          ...(status === 429
            ? { "Retry-After": { schema: { type: "integer", minimum: 1 } } }
            : {}),
        },
        description:
          "Sanitized problem; 404 for missing/foreign/unavailable, 409 for stale version or quota",
        content: {
          "application/problem+json": { schema: ref("ProblemResponse") },
        },
      }),
    ),
  );
}
@ApiTags("Formulas")
@Controller("formulas")
export class FormulaController {
  constructor(
    @Inject(FormulaService) private readonly service: FormulaService,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}
  private check(r: AuthRequest) {
    this.auth.boundary(r, true);
    if (
      !/^application\/json(?:\s*;|$)/i.test(
        String(r.headers["content-type"] ?? ""),
      )
    )
      throw new UnsupportedMediaTypeException();
  }
  @Get()
  @docs("list_formulas", "FormulaList")
  list(@Req() r: AuthRequest) {
    return this.service.owner(r, "list");
  }
  @Post()
  @HttpCode(200)
  @docs("create_formula", "FormulaDocument", "FormulaWrite")
  create(@Body() raw: unknown, @Req() r: AuthRequest) {
    this.check(r);
    const b = object(raw, ["name", "spec"]);
    return this.service.owner(r, "create", null, null, {
      name: label(b.name),
      spec: parseFormula(b.spec),
    });
  }
  @Post("preview")
  @HttpCode(200)
  @docs("preview_formula", "FormulaResult", "FormulaRequest")
  preview(@Body() raw: unknown, @Req() r: AuthRequest) {
    this.check(r);
    return this.service.preview(r, raw);
  }
  @Get(":id")
  @ApiParam({ name: "id", format: "uuid" })
  @docs("get_formula", "FormulaDocument")
  get(@Param("id") id: string, @Req() r: AuthRequest) {
    return this.service.owner(r, "get", uuid(id));
  }
  @Put(":id")
  @ApiParam({ name: "id", format: "uuid" })
  @docs("version_formula", "FormulaDocument", "FormulaWrite", true)
  update(@Param("id") id: string, @Body() raw: unknown, @Req() r: AuthRequest) {
    this.check(r);
    const b = object(raw, ["name", "spec"]);
    return this.service.owner(
      r,
      "update",
      uuid(id),
      version(r.headers["if-match"]),
      { name: label(b.name), spec: parseFormula(b.spec) },
    );
  }
  @Delete(":id")
  @ApiParam({ name: "id", format: "uuid" })
  @docs("delete_formula", "FormulaDocument", "EmptyFormulaBody", true)
  remove(@Param("id") id: string, @Body() raw: unknown, @Req() r: AuthRequest) {
    this.check(r);
    object(raw, []);
    return this.service.owner(
      r,
      "delete",
      uuid(id),
      version(r.headers["if-match"]),
    );
  }
  @Post(":id/result-sharing")
  @HttpCode(200)
  @ApiParam({ name: "id", format: "uuid" })
  @docs("share_formula_results", "FormulaDocument", "FormulaSharing", true)
  sharing(
    @Param("id") id: string,
    @Body() raw: unknown,
    @Req() r: AuthRequest,
  ) {
    this.check(r);
    const b = object(raw, ["resultSharing"]);
    if (typeof b.resultSharing !== "boolean") object(null, []);
    return this.service.owner(
      r,
      "sharing",
      uuid(id),
      version(r.headers["if-match"]),
      b,
    );
  }
}
