import { PrivateStatisticsController } from "./private-statistics/controller";
import { PrivateStatisticsService } from "./private-statistics/service";
import { privateStatisticsLimits } from "./private-statistics/limits";
import { CrossAnalysisController } from "./cross-analysis/controller";
import { CrossAnalysisService } from "./cross-analysis/service";
import { analysisSchemas } from "./cross-analysis/openapi";
import { FormulaController } from "./formulas/controller";
import { FormulaDatabase } from "./formulas/database";
import { FormulaService } from "./formulas/service";
import { formulaSchemas } from "./formulas/openapi";
import { formulaLimits, FormulaCapacityError } from "./formulas/limits";
import { DashboardError } from "./dashboards/error";
import {
  DashboardController,
  DashboardReadController,
} from "./dashboards/controller";
import { DashboardService } from "./dashboards/service";
import { DashboardDatabase } from "./dashboards/database";
import { dashboardLimits } from "./dashboards/limits";
import "reflect-metadata";
import { ManifestService } from "./manifests/service";
import { ManifestDatabase } from "./manifests/database";
import { AuthController, AccountController } from "./auth/controller";
import { AuthService } from "./auth/service";
import { AuthDatabase } from "./auth/database";
import { authConfig } from "./auth/config";
import { authLimits } from "./auth/limits";
import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  Module,
} from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import helmet from "helmet";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { ComparisonController } from "./analysis/controller";
import { ComparisonError } from "./analysis/model";
import { DatabaseService } from "./database.service";
import { StatisticsController } from "./statistics/controller";
import { StatisticsService } from "./statistics/service";
import { publicLimits, PUBLIC_CAPACITY } from "./statistics/limits";
import { OpenApiController, OPENAPI_RENDER } from "./openapi.controller";
import { HealthController } from "./health.controller";
@Catch()
class ProblemFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : ((
            {
              "entity.too.large": 413,
              "entity.parse.failed": 400,
              "encoding.unsupported": 415,
              "charset.unsupported": 415,
            } as Record<string, number>
          )[(exception as { type?: string })?.type ?? ""] ?? 500);
    const title =
      (
        {
          400: "Bad Request",
          401: "Unauthorized",
          403: "Forbidden",
          404: "Not Found",
          409: "Conflict",
          413: "Payload Too Large",
          415: "Unsupported Media Type",
          422: "Unprocessable Content",
          429: "Too Many Requests",
          503: "Service Unavailable",
        } as Record<number, string>
      )[status] ?? "Request failed";
    if (status === 429)
      host
        .switchToHttp()
        .getResponse()
        .setHeader(
          "Retry-After",
          exception instanceof FormulaCapacityError
            ? String(exception.retryAfter)
            : "300",
        );
    host
      .switchToHttp()
      .getResponse()
      .status(status)
      .type("application/problem+json")
      .json({
        type: "about:blank",
        title,
        status,
        ...(exception instanceof ComparisonError ||
        exception instanceof DashboardError
          ? { code: exception.code, detail: exception.detail }
          : {}),
      });
  }
}
export async function createApp(
  database?: Pick<DatabaseService, "ready">,
  options: {
    globalRequestsPerMinute?: number;
    privateStatisticsFile?: string;
    authService?: AuthService;
    authRequestsPerMinute?: number;
    manifestDatabase?: ManifestDatabase;
    dashboardDatabase?: DashboardDatabase;
    dashboardRequestsPerMinute?: number;
    formulaDatabase?: FormulaDatabase;
    formulaRequestsPerMinute?: number;
  } = {},
) {
  const document = { render: (): unknown => undefined };
  @Module({
    controllers: [
      PrivateStatisticsController,
      AuthController,
      AccountController,
      HealthController,
      StatisticsController,
      ComparisonController,
      CrossAnalysisController,
      OpenApiController,
      FormulaController,
      DashboardController,
      DashboardReadController,
    ],
    providers: [
      {
        provide: PrivateStatisticsService,
        inject: [AuthService],
        useFactory: (auth: AuthService) =>
          new PrivateStatisticsService(
            auth,
            options.privateStatisticsFile ??
              process.env.PRIVATE_STATISTICS_FILE,
          ),
      },
      StatisticsService,
      {
        provide: CrossAnalysisService,
        inject: [StatisticsService, AuthService, FormulaService],
        useFactory: (
          stats: StatisticsService,
          auth: AuthService,
          formulas: FormulaService,
        ) => new CrossAnalysisService(stats, auth, formulas),
      },
      {
        provide: FormulaDatabase,
        useFactory: () =>
          options.formulaDatabase ??
          (process.env.FORMULA_DATABASE_URL
            ? new FormulaDatabase(process.env.FORMULA_DATABASE_URL)
            : undefined),
      },
      {
        provide: FormulaService,
        inject: [AuthService, StatisticsService, FormulaDatabase],
        useFactory: (
          auth: AuthService,
          stats: StatisticsService,
          db?: FormulaDatabase,
        ) => new FormulaService(auth, stats, db),
      },
      {
        provide: DashboardDatabase,
        useFactory: () =>
          options.dashboardDatabase ??
          (process.env.DASHBOARD_DATABASE_URL
            ? new DashboardDatabase(process.env.DASHBOARD_DATABASE_URL)
            : undefined),
      },
      {
        provide: DashboardService,
        inject: [
          AuthService,
          StatisticsService,
          DashboardDatabase,
          FormulaService,
          CrossAnalysisService,
        ],
        useFactory: (
          auth: AuthService,
          stats: StatisticsService,
          db?: DashboardDatabase,
          formulas?: FormulaService,
          analysis?: CrossAnalysisService,
        ) => new DashboardService(auth, stats, db, formulas, analysis),
      },
      {
        provide: ManifestDatabase,
        useFactory: () =>
          options.manifestDatabase ??
          (process.env.MANIFEST_DATABASE_URL
            ? new ManifestDatabase(process.env.MANIFEST_DATABASE_URL)
            : undefined),
      },
      {
        provide: ManifestService,
        inject: [StatisticsService, ManifestDatabase],
        useFactory: (
          statistics: StatisticsService,
          manifests?: ManifestDatabase,
        ) => new ManifestService(statistics, manifests),
      },
      {
        provide: AuthService,
        useFactory: () =>
          options.authService ??
          (process.env.AUTH_DATABASE_URL
            ? new AuthService(
                new AuthDatabase(process.env.AUTH_DATABASE_URL),
                authConfig(),
              )
            : new AuthService()),
      },
      { provide: OPENAPI_RENDER, useValue: document },
      database
        ? { provide: DatabaseService, useValue: database }
        : { provide: DatabaseService, useFactory: () => new DatabaseService() },
    ],
  })
  class AppModule {}
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: false,
    bodyParser: false,
    abortOnError: false,
  });
  app.setGlobalPrefix("api/v1");
  app.use(helmet());
  app.use(privateStatisticsLimits());
  app.use(publicLimits(options.globalRequestsPerMinute));
  app.use(authLimits(options.authRequestsPerMinute));
  app.use(formulaLimits(options.formulaRequestsPerMinute));
  app.use(dashboardLimits(options.dashboardRequestsPerMinute));
  app.useBodyParser("json", { limit: "16kb", strict: true, inflate: false });
  app.useGlobalFilters(new ProblemFilter());
  app.enableShutdownHooks();
  let cached: ReturnType<typeof createDocument> | undefined;
  document.render = () => (cached ??= createDocument(app));
  return app;
}
export function createDocument(app: Awaited<ReturnType<typeof createApp>>) {
  const config = new DocumentBuilder()
    .setTitle("Wirtschaft API")
    .setVersion("0.5.0")
    .addCookieAuth(
      "__Host-wirtschaft_session",
      {
        type: "apiKey",
        in: "cookie",
        description:
          "Host-only opaque HttpOnly session cookie; local loopback development uses wirtschaft_session. No bearer/secret examples.",
      },
      "browserSession",
    )
    .setDescription(
      `Anonymous public catalog and bounded observations. Published datasets only; exact decimal-text measurements and retained revision history. Owner-scoped dashboards and reviewed read-only shares use independent session-bound capabilities, quotas and immutable evidence. Credentials and raw import records are excluded. Public statistics and comparisons share a global capacity of ${PUBLIC_CAPACITY.requestsPerMinute} requests per minute per API process and a separate ${PUBLIC_CAPACITY.concurrentRequests}-request concurrency cap. This is not a per-client quota; client IPs and forwarded headers are not used. Health and OpenAPI are outside these limits.`,
    )
    .build();
  const document = SwaggerModule.createDocument(app, config);
  // The current DTOs use the common 3.0/3.1 schema subset; the result is validated as 3.1 in tests.
  document.openapi = "3.1.0";
  // Nest uses nullable in its schema metadata; express that null union explicitly in OpenAPI 3.1.
  const convert = (value: unknown): void => {
    if (!value || typeof value !== "object") return;
    const schema = value as Record<string, unknown>;
    if (schema.type === "object" && schema.properties)
      schema.additionalProperties = false;
    if (schema.nullable === true) {
      delete schema.nullable;
      if (typeof schema.type === "string" && !schema.allOf && !schema.$ref)
        schema.type = [schema.type, "null"];
      else {
        const previous = { ...schema };
        for (const key of Object.keys(schema)) delete schema[key];
        schema.anyOf = [previous, { type: "null" }];
      }
    }
    for (const child of Object.values(schema))
      if (Array.isArray(child)) child.forEach(convert);
      else convert(child);
  };
  convert(document.components?.schemas);
  const observation = document.components?.schemas?.ObservationDto as Record<
    string,
    unknown
  >;
  observation.allOf = [
    {
      if: {
        properties: {
          status: { enum: ["missing", "suppressed", "retracted"] },
        },
        required: ["status"],
      },
      then: {
        properties: {
          value: { type: "null" },
          statusReason: { type: "string", minLength: 1 },
        },
        required: ["statusReason"],
      },
      else: { properties: { value: { type: "string" } } },
    },
  ];
  const schemas = document.components?.schemas as Record<
    string,
    Record<string, unknown>
  >;
  for (const name of ["DashboardTileDto", "SharedTileDto"])
    schemas[name]!.allOf = [
      {
        if: {
          properties: { state: { const: "unavailable" } },
          required: ["state"],
        },
        then: { not: { required: ["result"] } },
      },
    ];
  (schemas.SharedTileDto!.allOf as object[]).push({
    if: { properties: { state: { const: "available" } }, required: ["state"] },
    then: { required: ["result"] },
  });
  schemas.ComparisonRequestDto!.allOf = [
    {
      if: { properties: { mode: { const: "index" } }, required: ["mode"] },
      then: { required: ["basePeriod"] },
      else: { not: { required: ["basePeriod"] } },
    },
    {
      if: { required: ["asOf"] },
      then: {
        properties: {
          series: {
            items: {
              not: {
                anyOf: [
                  { required: ["revisionNo"] },
                  { required: ["sourceVintage"] },
                ],
              },
            },
          },
        },
      },
    },
  ];
  schemas.ComparisonSelectionDto!.allOf = [
    { not: { required: ["revisionNo", "sourceVintage"] } },
  ];
  schemas.ComparisonValueDto!.allOf = [
    {
      if: {
        properties: { observation: { type: "null" } },
        required: ["observation"],
      },
      then: { properties: { value: { type: "null" } } },
    },
  ];
  Object.assign(
    schemas,
    structuredClone(formulaSchemas),
    structuredClone(analysisSchemas),
  );
  const ref = (name: string) => ({ $ref: "#/components/schemas/" + name });
  for (const name of ["DashboardTileInputDto", "DashboardTileDto"])
    (schemas[name]!.properties as Record<string, unknown>).request = {
      oneOf: [
        ref("ComparisonRequestDto"),
        ref("FormulaRequest"),
        ref("AnalysisRequest"),
      ],
    };
  (schemas.DashboardTileDto!.properties as Record<string, unknown>).result = {
    oneOf: [
      ref("ComparisonResponseDto"),
      ref("FormulaResult"),
      ref("AnalysisResult"),
    ],
  };
  (schemas.SharedTileDto!.properties as Record<string, unknown>).result = {
    oneOf: [
      ref("ComparisonResponseDto"),
      ref("SharedFormulaResult"),
      ref("SharedAnalysisResult"),
    ],
  };
  return document;
}
