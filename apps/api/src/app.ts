import "reflect-metadata";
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
      exception instanceof HttpException ? exception.getStatus() : 500;
    const title =
      (
        {
          400: "Bad Request",
          404: "Not Found",
          429: "Too Many Requests",
          503: "Service Unavailable",
        } as Record<number, string>
      )[status] ?? "Request failed";
    host
      .switchToHttp()
      .getResponse()
      .status(status)
      .type("application/problem+json")
      .json({ type: "about:blank", title, status });
  }
}
export async function createApp(
  database?: Pick<DatabaseService, "ready">,
  options: { globalRequestsPerMinute?: number } = {},
) {
  const document = { render: (): unknown => undefined };
  @Module({
    controllers: [HealthController, StatisticsController, OpenApiController],
    providers: [
      StatisticsService,
      { provide: OPENAPI_RENDER, useValue: document },
      database
        ? { provide: DatabaseService, useValue: database }
        : { provide: DatabaseService, useFactory: () => new DatabaseService() },
    ],
  })
  class AppModule {}
  const app = await NestFactory.create(AppModule, {
    logger: false,
    bodyParser: false,
    abortOnError: false,
  });
  app.setGlobalPrefix("api/v1");
  app.use(helmet());
  app.use(publicLimits(options.globalRequestsPerMinute));
  app.useGlobalFilters(new ProblemFilter());
  app.enableShutdownHooks();
  let cached: ReturnType<typeof createDocument> | undefined;
  document.render = () => (cached ??= createDocument(app));
  return app;
}
export function createDocument(app: Awaited<ReturnType<typeof createApp>>) {
  const config = new DocumentBuilder()
    .setTitle("Wirtschaft API")
    .setVersion("0.2.0")
    .setDescription(
      `Anonymous public catalog and bounded observations. Published datasets only; exact decimal-text measurements and retained revision history. Credentials, private resources and raw import records are excluded. Public statistics share a global capacity of ${PUBLIC_CAPACITY.requestsPerMinute} requests per minute per API process and a separate ${PUBLIC_CAPACITY.concurrentRequests}-request concurrency cap. This is not a per-client quota; client IPs and forwarded headers are not used. Health and OpenAPI are outside these limits.`,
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
      if (typeof schema.type === "string") schema.type = [schema.type, "null"];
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
  return document;
}
