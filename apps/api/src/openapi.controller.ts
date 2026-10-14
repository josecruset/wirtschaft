import { Controller, Get, Inject } from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
export const OPENAPI_RENDER = "OPENAPI_RENDER";
@ApiTags("Operations")
@Controller("openapi.json")
export class OpenApiController {
  constructor(
    @Inject(OPENAPI_RENDER)
    private readonly document: { render: () => unknown },
  ) {}
  @Get()
  @ApiOperation({ operationId: "get_openapi" })
  @ApiResponse({
    status: 200,
    description: "Generated OpenAPI 3.1 document for implemented routes",
    schema: {
      type: "object",
      required: ["openapi", "info", "paths"],
      properties: {
        openapi: { type: "string", enum: ["3.1.0"] },
        info: { type: "object" },
        paths: { type: "object" },
      },
    },
  })
  openapi() {
    return this.document.render();
  }
}
