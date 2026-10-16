import {
  applyDecorators,
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Post,
  Req,
  Res,
  UnsupportedMediaTypeException,
} from "@nestjs/common";
import {
  ApiBody,
  ApiCookieAuth,
  ApiExtraModels,
  ApiHeader,
  ApiOperation,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from "@nestjs/swagger";
import { ProblemResponse } from "../health.controller";
import { AuthService, type AuthRequest, type AuthResponse } from "./service";
import {
  AcceptedDto,
  AccountExportRequestDto,
  AccountExportPageDto,
  AccountCloseDto,
  EmailDto,
  EmptyAuthDto,
  LoginDto,
  OneTimeTokenDto,
  RegisterDto,
  ResetPasswordDto,
  UserSessionDto,
} from "./dto";
function docs(
  input: () => unknown,
  output: (() => unknown) | undefined,
  status: number,
  operationId: string,
  cookieAuth = false,
) {
  return applyDecorators(
    ApiOperation({
      operationId,
      description:
        "Separate authentication capability pool; no public-statistics privilege changes. Exact configured Origin/Host required for JSON POSTs. Sessions require verified active accounts; all identifiers/errors are enumeration-safe. Auth has independent 60/min global, 2-concurrent and 5/5min keyed-identifier limits.",
    }),
    ApiBody({ type: input() as never }),
    ...(cookieAuth
      ? [
          ApiCookieAuth("browserSession"),
          ApiHeader({
            name: "X-CSRF-Token",
            required: true,
            description:
              "Session-bound CSRF value read from the host-only CSRF cookie; not an authentication bearer.",
          }),
        ]
      : []),
    ApiResponse({
      status,
      ...(output ? { type: output() as never } : {}),
      headers: {
        "Cache-Control": { schema: { type: "string", enum: ["no-store"] } },
        ...(![
          "login_user",
          "refresh_session",
          "logout_user",
          "revoke_all_sessions",
          "reset_password",
        ].includes(operationId)
          ? {}
          : {
              "Set-Cookie": {
                schema: { type: "string" },
                description:
                  "Login/refresh use new host-only HttpOnly session and CSRF cookies. No token examples/payloads.",
              },
            }),
      },
    }),
    ...[400, 401, 403, 413, 415, 429, 500, 503].map((code) =>
      ApiResponse({
        status: code,
        description: (
          {
            400: "Invalid input or expired/consumed one-time token",
            401: "Invalid/unverified/disabled credentials or inactive session (generic)",
            403: "Origin/Host/CSRF rejected",
            413: "Body over 16 KiB",
            415: "JSON required; compressed input rejected",
            429: "Independent authentication resource/backoff limit",
            500: "Sanitized failure",
            503: "Authentication capability database/mail configuration unavailable",
          } as Record<number, string>
        )[code],
        headers: {
          "Cache-Control": { schema: { type: "string", enum: ["no-store"] } },
          ...(code === 429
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
  );
}
@ApiTags("Authentication")
@ApiExtraModels(ProblemResponse)
@Controller("auth")
export class AuthController {
  constructor(@Inject(AuthService) private readonly auth: AuthService) {}
  private check(request: AuthRequest) {
    this.auth.boundary(request, true);
    if (
      !/^application\/json(?:\s*;|$)/i.test(
        String(request.headers["content-type"] ?? ""),
      )
    )
      throw new UnsupportedMediaTypeException();
  }
  @Post("export-account")
  @HttpCode(200)
  @docs(
    () => AccountExportRequestDto,
    () => AccountExportPageDto,
    200,
    "export_own_account",
    true,
  )
  exportAccount(@Body() b: unknown, @Req() r: AuthRequest) {
    this.check(r);
    return this.auth.exportAccount(b, r);
  }
  @Post("close-account")
  @HttpCode(204)
  @docs(() => AccountCloseDto, undefined, 204, "close_own_account", true)
  closeAccount(
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) response: AuthResponse,
  ) {
    this.check(r);
    return this.auth.closeAccount(b, r, response);
  }
  @Post("register")
  @HttpCode(202)
  @docs(() => RegisterDto, () => AcceptedDto, 202, "register_user")
  register(@Body() b: unknown, @Req() r: AuthRequest) {
    this.check(r);
    return this.auth.register(b);
  }
  @Post("login")
  @HttpCode(200)
  @docs(() => LoginDto, () => UserSessionDto, 200, "login_user")
  login(
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) response: AuthResponse,
  ) {
    this.check(r);
    return this.auth.login(b, r, response);
  }
  @Post("refresh")
  @HttpCode(200)
  @docs(() => EmptyAuthDto, () => UserSessionDto, 200, "refresh_session", true)
  refresh(
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) response: AuthResponse,
  ) {
    this.check(r);
    return this.auth.refresh(b, r, response);
  }
  @Post("logout")
  @HttpCode(204)
  @docs(() => EmptyAuthDto, undefined, 204, "logout_user", true)
  logout(
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) response: AuthResponse,
  ) {
    this.check(r);
    return this.auth.revoke(b, r, response);
  }
  @Post("revoke")
  @HttpCode(204)
  @docs(() => EmptyAuthDto, undefined, 204, "revoke_all_sessions", true)
  revoke(
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) response: AuthResponse,
  ) {
    this.check(r);
    return this.auth.revoke(b, r, response, true);
  }
  @Post("request-verification")
  @HttpCode(202)
  @docs(() => EmailDto, () => AcceptedDto, 202, "request_email_verification")
  requestVerification(@Body() b: unknown, @Req() r: AuthRequest) {
    this.check(r);
    return this.auth.requestToken(b, "verify_email");
  }
  @Post("verify-email")
  @HttpCode(204)
  @docs(() => OneTimeTokenDto, undefined, 204, "verify_email")
  verify(
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) response: AuthResponse,
  ) {
    this.check(r);
    return this.auth.consume(b, "verify_email", response);
  }
  @Post("request-password-reset")
  @HttpCode(202)
  @docs(() => EmailDto, () => AcceptedDto, 202, "request_password_reset")
  requestReset(@Body() b: unknown, @Req() r: AuthRequest) {
    this.check(r);
    return this.auth.requestToken(b, "reset_password");
  }
  @Post("reset-password")
  @HttpCode(204)
  @docs(() => ResetPasswordDto, undefined, 204, "reset_password")
  reset(
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) response: AuthResponse,
  ) {
    this.check(r);
    return this.auth.consume(b, "reset_password", response);
  }
}
@ApiTags("Account")
@ApiExtraModels(ProblemResponse)
@Controller("users")
export class AccountController {
  constructor(@Inject(AuthService) private readonly auth: AuthService) {}
  @Get("me")
  @ApiCookieAuth("browserSession")
  @ApiOperation({ operationId: "get_current_user" })
  @ApiResponse({
    status: 200,
    type: UserSessionDto,
    headers: {
      "Cache-Control": { schema: { type: "string", enum: ["no-store"] } },
    },
  })
  @ApiResponse({
    status: 401,
    description: "No active verified session",
    content: {
      "application/problem+json": {
        schema: { $ref: getSchemaPath(ProblemResponse) },
      },
    },
  })
  @ApiResponse({
    status: 403,
    description: "Host rejected",
    content: {
      "application/problem+json": {
        schema: { $ref: getSchemaPath(ProblemResponse) },
      },
    },
  })
  @ApiResponse({
    status: 429,
    description: "Auth capacity exceeded",
    headers: { "Retry-After": { schema: { type: "integer", minimum: 1 } } },
    content: {
      "application/problem+json": {
        schema: { $ref: getSchemaPath(ProblemResponse) },
      },
    },
  })
  @ApiResponse({
    status: 503,
    description: "Auth database unavailable",
    content: {
      "application/problem+json": {
        schema: { $ref: getSchemaPath(ProblemResponse) },
      },
    },
  })
  me(@Req() r: AuthRequest) {
    return this.auth.me(r);
  }
}
