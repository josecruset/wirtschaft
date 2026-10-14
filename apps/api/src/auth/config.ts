export interface AuthConfig {
  publicOrigin: string;
  secure: boolean;
  sessionCookie: string;
  csrfCookie: string;
  mailMode: "disabled" | "memory" | "smtp";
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
