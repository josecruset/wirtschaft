// Process-local abuse/resource limits; no client-supplied forwarded headers are trusted.
export function publicLimits(maxRequests = 120) {
  const windows = new Map<string, { start: number; count: number }>();
  let active = 0;
  return (
    request: { path: string; ip?: string; socket: { remoteAddress?: string } },
    response: {
      status: (s: number) => {
        type: (t: string) => { json: (body: object) => void };
      };
      setHeader: (k: string, v: string) => void;
      once: (event: string, callback: () => void) => void;
    },
    next: () => void,
  ) => {
    if (
      !/^\/api\/v1\/(indicators|regions|sources|datasets|series)(\/|$)/.test(
        request.path,
      )
    ) {
      next();
      return;
    }
    response.setHeader("Cache-Control", "no-store");
    const now = Date.now();
    const key = request.ip ?? request.socket.remoteAddress ?? "unknown";
    for (const [ip, window] of windows)
      if (now - window.start >= 60000) windows.delete(ip);
    if ((!windows.has(key) && windows.size >= 4096) || active >= 8) {
      response.setHeader("Retry-After", "1");
      response
        .status(429)
        .type("application/problem+json")
        .json({ type: "about:blank", title: "Too Many Requests", status: 429 });
      return;
    }
    const window = windows.get(key) ?? { start: now, count: 0 };
    window.count++;
    windows.set(key, window);
    if (window.count > maxRequests) {
      response.setHeader(
        "Retry-After",
        String(Math.max(1, Math.ceil((60000 - now + window.start) / 1000))),
      );
      response
        .status(429)
        .type("application/problem+json")
        .json({ type: "about:blank", title: "Too Many Requests", status: 429 });
      return;
    }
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
