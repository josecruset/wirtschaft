import { HttpException } from "@nestjs/common";
export class DashboardError extends HttpException {
  constructor(
    readonly code: "stale_version" | "storage_limit",
    readonly detail: string,
  ) {
    super(detail, 409);
  }
}
