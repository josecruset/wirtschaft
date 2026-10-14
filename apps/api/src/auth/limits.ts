import { createHmac, randomBytes } from "node:crypto";
import { HttpException } from "@nestjs/common";
export class IdentityLimits {
  private secret = randomBytes(32);
  private windows = new Map<string, { start: number; count: number }>();
  constructor(
    private readonly maximum = 5,
    private readonly clock = () => performance.now(),
  ) {}
  check(identities: string[]) {
    const now = this.clock();
    for (const [key, w] of this.windows)
      if (now - w.start >= 300000) this.windows.delete(key);
    const keys = [...new Set(identities)].map((id) =>
      createHmac("sha256", this.secret).update(id).digest("hex"),
    );
    if (
      keys.some((key) => !this.windows.has(key) && this.windows.size >= 4096) ||
      keys.some((key) => (this.windows.get(key)?.count ?? 0) >= this.maximum)
    )
      throw new HttpException("Too Many Requests", 429);
    for (const key of keys) {
      const w = this.windows.get(key) ?? { start: now, count: 0 };
      w.count++;
      this.windows.set(key, w);
    }
  }
}
// Independent auth resource budget; IP/forwarded identities never choose buckets.
export function authLimits(maximum = 60) {
  let start = performance.now(),
    count = 0,
    active = 0;
  return (
    req: { path: string; method: string },
    res: {
      setHeader: (k: string, v: string) => void;
      status: (s: number) => {
        type: (t: string) => { json: (b: object) => void };
      };
      once: (e: string, cb: () => void) => void;
    },
    next: () => void,
  ) => {
    if (!/^\/api\/v1\/(auth(?:\/|$)|users\/me(?:\/|$))/i.test(req.path)) {
      next();
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    if (performance.now() - start >= 60000) {
      start = performance.now();
      count = 0;
    }
    if (count >= maximum || active >= 2) {
      res.setHeader(
        "Retry-After",
        active >= 2
          ? "1"
          : String(
              Math.max(
                1,
                Math.ceil((60000 - performance.now() + start) / 1000),
              ),
            ),
      );
      res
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
    res.once("finish", release);
    res.once("close", release);
    next();
  };
}
