export const PRIVATE_CAPACITY = {
  requestsPerMinute: 60,
  concurrentRequests: 2,
} as const;

// Global process capacity, independent of proxy topology and claimed client identity.
// A per-client quota requires a separately verified/sanitized trusted proxy chain.
export function privateStatisticsLimits(
  maxRequests: number = PRIVATE_CAPACITY.requestsPerMinute,
  clock: () => number = () => performance.now(),
) {
  let start = clock();
  let count = 0;
  let active = 0;
  return (
    request: { path: string },
    response: {
      status: (s: number) => {
        type: (t: string) => { json: (body: object) => void };
      };
      setHeader: (k: string, v: string) => void;
      once: (event: string, callback: () => void) => void;
    },
    next: () => void,
  ) => {
    if (!/^\/api\/v1\/private(\/|$)/i.test(request.path)) {
      next();
      return;
    }
    response.setHeader("Cache-Control", "no-store");
    const now = clock();
    if (now - start >= 60000) {
      start = now;
      count = 0;
    }
    if (active >= PRIVATE_CAPACITY.concurrentRequests) {
      response.setHeader("Retry-After", "1");
      response
        .status(429)
        .type("application/problem+json")
        .json({ type: "about:blank", title: "Too Many Requests", status: 429 });
      return;
    }
    if (count >= maxRequests) {
      response.setHeader(
        "Retry-After",
        String(Math.max(1, Math.ceil((60000 - now + start) / 1000))),
      );
      response
        .status(429)
        .type("application/problem+json")
        .json({ type: "about:blank", title: "Too Many Requests", status: 429 });
      return;
    }
    count++;
    active++;
    let released = false;
    const release = () => {
      if (!released) {
        active--;
        released = true;
      }
    };
    response.once("finish", release);
    response.once("close", release);
    next();
  };
}
