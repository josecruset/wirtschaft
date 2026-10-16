import {
  constants,
  openSync,
  readFileSync,
  fstatSync,
  closeSync,
} from "node:fs";
function protectedText(path: string) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || (stat.mode & 0o077) !== 0 || stat.size > 8192)
      throw Error("Unsafe authentication secret file");
    return readFileSync(fd, "utf8").trim();
  } finally {
    closeSync(fd);
  }
}
export interface AuthConfig {
  publicOrigin: string;
  secure: boolean;
  sessionCookie: string;
  csrfCookie: string;
  mailMode: "disabled" | "memory" | "smtp";
  outboxKey?: Buffer;
  smtp?: {
    host: string;
    port: number;
    secure: boolean;
    from: string;
    user?: string;
    pass?: string;
  };
}
export function authConfig(
  env: Record<string, string | undefined> = process.env,
): AuthConfig {
  if (env.AUTH_SMTP_CONFIG_FILE) {
    const input = JSON.parse(
      protectedText(env.AUTH_SMTP_CONFIG_FILE),
    ) as Record<string, unknown>;
    if (
      Object.keys(input).some(
        (k) => !["host", "port", "secure", "from", "user", "pass"].includes(k),
      )
    )
      throw Error("Invalid SMTP configuration");
    env = {
      ...env,
      AUTH_SMTP_HOST: String(input.host ?? ""),
      AUTH_SMTP_PORT: String(input.port ?? ""),
      AUTH_SMTP_FROM: String(input.from ?? ""),
      AUTH_SMTP_USER: String(input.user ?? ""),
      AUTH_SMTP_PASSWORD: String(input.pass ?? ""),
    };
  }
  const origin = new URL(env.AUTH_PUBLIC_ORIGIN ?? "");
  const local = env.AUTH_MODE === "local";
  if (!local && env.AUTH_MODE !== "https")
    throw new Error("Explicit AUTH_MODE required");
  if (
    origin.username ||
    origin.password ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash ||
    (local
      ? origin.protocol !== "http:" ||
        !["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname)
      : origin.protocol !== "https:")
  )
    throw new Error("Unsafe auth origin");
  const mailMode = env.AUTH_MAIL_MODE ?? "disabled";
  if (
    !["disabled", "memory", "smtp"].includes(mailMode) ||
    (mailMode === "memory" && !local)
  )
    throw new Error("Unsafe mail configuration");
  const config: AuthConfig = {
    publicOrigin: origin.origin,
    secure: !local,
    sessionCookie: local ? "wirtschaft_session" : "__Host-wirtschaft_session",
    csrfCookie: local ? "wirtschaft_csrf" : "__Host-wirtschaft_csrf",
    mailMode: mailMode as AuthConfig["mailMode"],
  };
  if (mailMode === "smtp") {
    if (!env.AUTH_OUTBOX_KEY_FILE)
      throw Error("Protected durable mail key required");
    const key = protectedText(env.AUTH_OUTBOX_KEY_FILE);
    if (!/^[0-9a-f]{64}$/.test(key)) throw Error("Invalid durable mail key");
    config.outboxKey = Buffer.from(key, "hex");
    const port = Number(env.AUTH_SMTP_PORT ?? "465");
    if (
      !env.AUTH_SMTP_HOST ||
      !env.AUTH_SMTP_FROM ||
      !/^[a-zA-Z0-9.-]+$/.test(env.AUTH_SMTP_HOST) ||
      !/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(env.AUTH_SMTP_FROM) ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535 ||
      /[\r\n]/.test(env.AUTH_SMTP_FROM) ||
      !!env.AUTH_SMTP_USER !== !!env.AUTH_SMTP_PASSWORD
    )
      throw new Error("Missing safe SMTP inputs");
    config.smtp = {
      host: env.AUTH_SMTP_HOST,
      port,
      secure: port === 465,
      from: env.AUTH_SMTP_FROM,
      ...(env.AUTH_SMTP_USER
        ? { user: env.AUTH_SMTP_USER, pass: env.AUTH_SMTP_PASSWORD }
        : {}),
    };
  }
  return config;
}
