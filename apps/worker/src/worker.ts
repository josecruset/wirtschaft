import { createServer } from "node:http";
export function createWorkerServer(probe: () => Promise<void>, mode = "idle") {
  return createServer(async (request, response) => {
    if (request.method !== "GET" || request.url !== "/health") {
      response.writeHead(404).end();
      return;
    }
    try {
      await probe();
      response
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify({ status: "ok", mode }));
    } catch {
      response
        .writeHead(503, { "Content-Type": "application/json" })
        .end(JSON.stringify({ status: "unavailable" }));
    }
  });
}
