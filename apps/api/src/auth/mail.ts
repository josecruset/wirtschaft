import nodemailer from "nodemailer";
import type { AuthConfig } from "./config";
export interface AuthMail {
  to: string;
  purpose: "verify_email" | "reset_password";
  link: string;
  expiresAt: number;
  messageId?: string;
}
export interface MailProvider {
  send(message: AuthMail): Promise<void>;
  close?(): void;
}
export class MemoryMailProvider implements MailProvider {
  private messages: AuthMail[] = [];
  async send(message: AuthMail) {
    this.messages = this.messages.filter((m) => m.expiresAt > Date.now());
    if (this.messages.length >= 100) this.messages.shift();
    this.messages.push(message);
  }
  // In-process test/operator harness only. Never exposed over HTTP, persisted or logged.
  take(to: string, purpose: AuthMail["purpose"]) {
    let i = this.messages.length - 1;
    while (
      i >= 0 &&
      !(
        this.messages[i]!.to === to &&
        this.messages[i]!.purpose === purpose &&
        this.messages[i]!.expiresAt > Date.now()
      )
    )
      i--;
    if (i < 0) return undefined;
    return this.messages.splice(i, 1)[0];
  }
  close() {
    this.messages = [];
  }
}
export function configuredMail(config: AuthConfig): MailProvider | undefined {
  if (config.mailMode === "disabled") return undefined;
  if (config.mailMode === "memory") return new MemoryMailProvider();
  const smtp = config.smtp!;
  const transport = nodemailer.createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.secure,
    requireTLS: true,
    tls: { rejectUnauthorized: true, minVersion: "TLSv1.2" },
    auth: smtp.user ? { user: smtp.user, pass: smtp.pass! } : undefined,
    connectionTimeout: 5000,
    greetingTimeout: 5000,
    socketTimeout: 10000,
    logger: false,
    debug: false,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  return {
    send: async (m) => {
      const result = await transport.sendMail({
        from: smtp.from,
        ...(m.messageId ? { messageId: `<${m.messageId}>` } : {}),
        to: m.to,
        subject:
          m.purpose === "verify_email"
            ? "Wirtschaft: E-Mail bestätigen"
            : "Wirtschaft: Passwort zurücksetzen",
        text: `Öffnen Sie den Link und bestätigen Sie die Aktion selbst:\n${m.link}\nWenn Sie dies nicht angefordert haben, ignorieren Sie diese E-Mail.`,
      });
      if (
        !result.accepted.some(
          (address) => String(address).toLowerCase() === m.to.toLowerCase(),
        )
      )
        throw new Error("SMTP recipient not accepted");
    },
    close: () => transport.close(),
  };
}
export class MailDispatcher {
  private queue: AuthMail[] = [];
  private running = false;
  private closed = false;
  failures = 0;
  constructor(readonly provider: MailProvider) {}
  enqueue(message: AuthMail) {
    if (this.closed || this.queue.length >= 100) {
      this.failures++;
      return;
    }
    this.queue.push(message);
    void this.drain();
  }
  private async drain() {
    if (this.running) return;
    this.running = true;
    while (!this.closed && this.queue.length) {
      const message = this.queue.shift()!;
      if (message.expiresAt <= Date.now()) continue;
      try {
        await this.provider.send(message);
      } catch {
        this.failures++; /* no addresses/tokens/provider errors in logs */
      }
    }
    this.running = false;
  }
  close() {
    this.closed = true;
    this.queue = [];
    this.provider.close?.();
  }
}
