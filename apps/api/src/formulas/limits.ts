import { HttpException } from "@nestjs/common";
export class FormulaCapacityError extends HttpException {
  constructor(public readonly retryAfter: number) {
    super("Formula capacity exceeded", 429);
  }
}
// Preview and internal dashboard captures share this process budget.
export class FormulaExecutionBudget {
  private active = 0;
  private count = 0;
  private start: number;
  constructor(private readonly clock = () => performance.now()) {
    this.start = clock();
  }
  async run<T>(task: () => Promise<T>): Promise<T> {
    const now = this.clock();
    if (now - this.start >= 60000) {
      this.start = now;
      this.count = 0;
    }
    if (this.active >= 2) throw new FormulaCapacityError(1);
    if (this.count >= 30)
      throw new FormulaCapacityError(
        Math.max(1, Math.ceil((60000 - now + this.start) / 1000)),
      );
    this.count++;
    this.active++;
    try {
      return await task();
    } finally {
      this.active--;
    }
  }
}
// Independent HTTP read/write process budgets; forwarded identities do not alter them.
export function formulaLimits(
  maxRequests: number = 120,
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
    if (!/^\/api\/v1\/(formulas)(\/|$)/i.test(request.path)) {
      next();
      return;
    }
    response.setHeader("Cache-Control", "no-store");
    const key = request.method === "GET" ? "read" : "write";
    const maximum = key === "write" ? Math.min(maxRequests, 30) : maxRequests;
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
