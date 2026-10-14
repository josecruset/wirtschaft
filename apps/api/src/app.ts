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
import { HealthController } from "./health.controller";
@Catch()
class ProblemFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const status =
      exception instanceof HttpException ? exception.getStatus() : 500;
    const title =
      status === 404
        ? "Not Found"
        : status === 503
          ? "Service Unavailable"
          : "Request failed";
    host
      .switchToHttp()
      .getResponse()
      .status(status)
      .type("application/problem+json")
      .json({ type: "about:blank", title, status });
  }
}
export async function createApp(database?: Pick<DatabaseService, "ready">) {
  @Module({
    controllers: [HealthController],
    providers: [
      database
        ? { provide: DatabaseService, useValue: database }
        : DatabaseService,
    ],
  })
  class AppModule {}
  const app = await NestFactory.create(AppModule, { logger: false });
  app.setGlobalPrefix("api/v1");
  app.use(helmet());
  app.useGlobalFilters(new ProblemFilter());
  app.enableShutdownHooks();
  return app;
}
export function createDocument(app: Awaited<ReturnType<typeof createApp>>) {
  const config = new DocumentBuilder()
    .setTitle("Wirtschaft API")
    .setVersion("0.1.0")
    .setDescription(
      "Implemented bootstrap routes only. Planned resources remain in openapi/openapi.json.",
    )
    .build();
  const document = SwaggerModule.createDocument(app, config);
  // The current DTOs use the common 3.0/3.1 schema subset; the result is validated as 3.1 in tests.
  document.openapi = "3.1.0";
  return document;
}
