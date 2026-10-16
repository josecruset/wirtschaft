import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { AuthDatabase } from "./database";
import type { AuthConfig } from "./config";
import { digest, validToken } from "./crypto";
import { email } from "./input";
import type { AuthMail, MailProvider } from "./mail";
export function sealMail(message: AuthMail, key: Buffer) {
  if (key.length !== 32) throw new Error("Invalid outbox key");
  const iv = randomBytes(12),
    cipher = createCipheriv("aes-256-gcm", key, iv);
  const secret = new URL(message.link).hash.split("=")[1] ?? "";
  if (!validToken(secret)) throw new Error("Invalid mail token");
  cipher.setAAD(Buffer.from(message.purpose + ":" + digest(secret)));
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(message), "utf8"),
    cipher.final(),
  ]);
  return [
    "v1",
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(":");
}
export interface QueuedMail {
  id: string;
  purpose: AuthMail["purpose"];
  ciphertext: string;
  tokenHash: string;
  expiresAt: string;
}
export function unsealMail(
  row: QueuedMail,
  key: Buffer,
  origin: string,
): AuthMail {
  const parts = row.ciphertext.split(":");
  if (parts.length !== 4 || parts[0] !== "v1" || key.length !== 32)
    throw Error("Invalid outbox payload");
  const decipher = createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(parts[1]!, "base64url"),
  );
  decipher.setAuthTag(Buffer.from(parts[2]!, "base64url"));
  decipher.setAAD(Buffer.from(row.purpose + ":" + row.tokenHash));
  const message = JSON.parse(
    Buffer.concat([
      decipher.update(Buffer.from(parts[3]!, "base64url")),
      decipher.final(),
    ]).toString("utf8"),
  ) as AuthMail;
  const url = new URL(message.link),
    secret = url.hash.split("=")[1] ?? "";
  if (
    email(message.to) !== message.to ||
    message.purpose !== row.purpose ||
    url.origin !== origin ||
    url.pathname !== "/" ||
    url.search ||
    url.username ||
    url.password ||
    url.hash !==
      `#${row.purpose === "verify_email" ? "verify" : "reset"}=${secret}` ||
    !validToken(secret) ||
    digest(secret) !== row.tokenHash ||
    !Number.isFinite(message.expiresAt) ||
    message.expiresAt <= Date.now() ||
    Date.parse(row.expiresAt) <= Date.now()
  )
    throw Error("Invalid outbox payload");
  return {
    ...message,
    expiresAt: Math.min(message.expiresAt, Date.parse(row.expiresAt)),
    messageId: `wirtschaft-${row.id}@${new URL(origin).hostname}`,
  };
}
export class DurableMailDispatcher {
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;
  private closed = false;
  private ticks = 0;
  constructor(
    readonly database: AuthDatabase,
    readonly provider: MailProvider,
    readonly config: AuthConfig,
  ) {
    if (!config.outboxKey || config.outboxKey.length !== 32)
      throw Error("Protected outbox key required");
  }
  start() {
    this.timer = setInterval(() => this.kick(), 2000);
    this.timer.unref();
    this.kick();
  }
  kick() {
    if (this.closed || this.running) return;
    this.running = this.drain()
      .catch(() => {
        console.error("Authentication mail queue unavailable");
      })
      .finally(() => {
        this.running = undefined;
      });
  }
  private async drain() {
    for (let i = 0; i < 4 && !this.closed; i++)
      if (!(await this.runOnce())) break;
    if (++this.ticks % 30 === 0) {
      const stats = await this.database.call<{
        queued: number;
        leased: number;
        failed: number;
        oldestPendingSeconds: number;
        closedAccountsPending?: number;
        closedAccountsOverdue?: number;
      }>("auth_mail_stats()", []);
      if (
        stats.failed ||
        stats.oldestPendingSeconds > 300 ||
        stats.closedAccountsPending
      )
        console.error(
          JSON.stringify({
            event: "authentication_mail_attention",
            queued: stats.queued,
            leased: stats.leased,
            failed: stats.failed,
            oldestPendingSeconds: stats.oldestPendingSeconds,
            closedAccountsPending: stats.closedAccountsPending,
            closedAccountsOverdue: stats.closedAccountsOverdue,
          }),
        );
    }
  }
  async runOnce() {
    const lease = randomUUID(),
      row = await this.database.call<QueuedMail | null>(
        "auth_mail_claim(uuid)",
        [lease],
      );
    if (!row) return false;
    let message: AuthMail;
    try {
      message = unsealMail(
        row,
        this.config.outboxKey!,
        this.config.publicOrigin,
      );
    } catch {
      await this.database.call("auth_mail_finish(uuid,uuid,boolean,text)", [
        row.id,
        lease,
        false,
        "payload_invalid",
      ]);
      return true;
    }
    let accepted = false;
    try {
      await this.provider.send(message);
      accepted = true;
    } catch {
      /* Provider errors can contain addresses and links; never log them. */
    }
    await this.database.call("auth_mail_finish(uuid,uuid,boolean,text)", [
      row.id,
      lease,
      accepted,
      accepted ? null : "provider_unavailable",
    ]);
    return true;
  }
  async close() {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    await this.running;
    this.provider.close?.();
  }
}
