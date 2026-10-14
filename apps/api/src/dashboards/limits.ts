// Independent private read/write and shared-read process budgets; forwarded identities do not alter them.
export function dashboardLimits(
  maxRequests: number = 240,
  clock: () => number = () => performance.now(),
) {
  const gates = new Map<string, { start: number; count: number }>();
  let start = clock();
  let count = 0;
  let active = 0;
  return (
    request: { path: string; method?: string },
    response: {
      status: (s: number) => {
        type: (t: string) => { json: (body: object) => void };
      };
      setHeader: (k: string, v: string) => void;
      once: (event: string, callback: () => void) => void;
    },
    next: () => void,
  ) => {
    if (!/^\/api\/v1\/(dashboards|shares|public)(\/|$)/i.test(request.path)) {
      next();
      return;
    }
    response.setHeader("Cache-Control", "no-store");
    const key = /^\/api\/v1\/(shares|public)(\/|$)/i.test(request.path)
      ? "share"
      : request.method === "GET"
        ? "read"
        : "write";
    const maximum =
      key === "share"
        ? Math.min(maxRequests, 120)
        : key === "write"
          ? Math.min(maxRequests, 60)
          : maxRequests;
    const gate = gates.get(key) ?? { start: clock(), count: 0 };
    gates.set(key, gate);
    start = gate.start;
    count = gate.count;
    const now = clock();
    if (now - start >= 60000) {
      start = now;
      count = 0;
    }
    if (active >= 2) {
      response.setHeader("Retry-After", "1");
      response
        .status(429)
        .type("application/problem+json")
        .json({ type: "about:blank", title: "Too Many Requests", status: 429 });
      return;
    }
    if (count >= maximum) {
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
    gate.count = count;
    gate.start = start;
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
