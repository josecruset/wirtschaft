import { setTimeout as sleep } from "node:timers/promises";
import { check, ImportError, MAX_BYTES } from "./source";
export interface Transport {
  fetch: typeof fetch;
  sleep: (milliseconds: number) => Promise<void>;
}
export const defaultTransport: Transport = {
  fetch,
  sleep: async (milliseconds) => {
    await sleep(milliseconds);
  },
};
export async function retrieve(
  url: string,
  transport: Transport,
  attempt: (status: number | null) => void,
) {
  for (let retry = 0; retry < 3; retry++) {
    // Conservative application throttle, including first requests and retries. No publisher rate claimed.
    await transport.sleep(1000);
    let response: Response;
    try {
      response = await transport.fetch(url, {
        signal: AbortSignal.timeout(30000),
        redirect: "error",
        headers: { Accept: "application/json" },
      });
    } catch {
      attempt(null);
      if (retry === 2) throw new ImportError("http_network");
      await transport.sleep(1000 * 2 ** retry);
      continue;
    }
    attempt(response.status);
    if (response.status === 429 || response.status >= 500) {
      await response.body?.cancel().catch(() => undefined);
      if (retry === 2) throw new ImportError("http_retry_exhausted");
      const header = response.headers.get("retry-after");
      const delay =
        header === null
          ? 1000 * 2 ** retry
          : /^\d+$/.test(header)
            ? Number(header) * 1000
            : Date.parse(header) - Date.now();
      check(Number.isFinite(delay) && delay <= 60000, "retry_after_limit");
      await transport.sleep(Math.max(1000, delay));
      continue;
    }
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => undefined);
      throw new ImportError("http_status");
    }
    const contentType = response.headers
      .get("content-type")
      ?.split(";", 1)[0]
      ?.trim()
      .toLowerCase();
    if (
      !["application/json", "application/vnd.sdmx.data+json"].includes(
        contentType ?? "",
      )
    ) {
      await response.body?.cancel().catch(() => undefined);
      throw new ImportError("http_content_type");
    }
    check(response.body, "http_empty_body");
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        bytes += value.length;
        check(bytes <= MAX_BYTES, "payload_limit");
        chunks.push(value);
      }
    } catch (error) {
      await reader.cancel().catch(() => undefined);
      throw error instanceof ImportError
        ? error
        : new ImportError("http_body_failure");
    }
    try {
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        Buffer.concat(chunks),
      );
    } catch {
      throw new ImportError("invalid_encoding");
    }
  }
  throw new ImportError("http_retry_exhausted");
}
