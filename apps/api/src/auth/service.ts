import {
  BadRequestException,
  ForbiddenException,
  OnModuleDestroy,
  OnModuleInit,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import { DurableMailDispatcher, sealMail } from "./outbox";
import { performance } from "node:perf_hooks";
import type { AuthConfig } from "./config";
import { AuthDatabase } from "./database";
import {
  approvedHash,
  checkPassword,
  digest,
  hashPassword,
  opaqueToken,
  sameDigest,
  validToken,
} from "./crypto";
import { body, email, password, token, username } from "./input";
import { IdentityLimits } from "./limits";
import { configuredMail, MailDispatcher, type MailProvider } from "./mail";
export interface UserSession {
  id: string;
  username: string;
  email: string;
  emailVerified: boolean;
  expiresAt: string;
}
export interface AuthRequest {
  headers: Record<string, string | string[] | undefined>;
  query?: Record<string, unknown>;
}
export interface AuthResponse {
  cookie: (
    name: string,
    value: string,
    options: Record<string, unknown>,
  ) => unknown;
  clearCookie: (name: string, options: Record<string, unknown>) => unknown;
}
function cookie(
  headers: AuthRequest["headers"],
  name: string,
): string | undefined {
  const raw = headers.cookie;
  if (typeof raw !== "string" || raw.length > 8192) return undefined;
  const found = raw
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.startsWith(name + "="));
  if (found.length !== 1) return undefined;
  const value = found[0]!.slice(name.length + 1);
  return validToken(value) ? value : undefined;
}
export class AuthService implements OnModuleInit, OnModuleDestroy {
  readonly limits: IdentityLimits;
  readonly mail?: MailDispatcher;
  readonly durableMail?: DurableMailDispatcher;
  private dummy = "";
  constructor(
    readonly database?: AuthDatabase,
    readonly config?: AuthConfig,
    provider?: MailProvider,
    identityLimit = 5,
  ) {
    this.limits = new IdentityLimits(identityLimit);
    const configured =
      provider ?? (config ? configuredMail(config) : undefined);
    if (configured && config?.mailMode === "smtp" && database)
      this.durableMail = new DurableMailDispatcher(
        database,
        configured,
        config,
      );
    else if (configured) this.mail = new MailDispatcher(configured);
  }
  async onModuleInit() {
    if (this.database) {
      await this.database.assertRole();
      this.dummy = await hashPassword(opaqueToken());
      this.durableMail?.start();
    }
  }
  async onModuleDestroy() {
    this.mail?.close();
    await this.durableMail?.close();
    await this.database?.close();
  }
  private enabled(): AuthDatabase {
    if (!this.database || !this.config) throw new ServiceUnavailableException();
    return this.database;
  }
  boundary(request: AuthRequest, mutation: boolean) {
    if (!this.config) throw new ServiceUnavailableException();
    const host = request.headers.host,
      origin = request.headers.origin;
    if (
      typeof host !== "string" ||
      host.toLowerCase() !==
        new URL(this.config.publicOrigin).host.toLowerCase()
    )
      throw new ForbiddenException();
    if (
      mutation &&
      (origin !== this.config.publicOrigin ||
        (request.headers["sec-fetch-site"] !== undefined &&
          !["same-origin", "none"].includes(
            String(request.headers["sec-fetch-site"]),
          )))
    )
      throw new ForbiddenException();
    if (request.query && Object.keys(request.query).length)
      throw new BadRequestException();
  }
  private async uniform(start: number) {
    const wait = 250 - (performance.now() - start);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  }
  private usableMail() {
    if (!this.mail && !this.durableMail)
      throw new ServiceUnavailableException();
  }
  private message(
    mail: string,
    purpose: "verify_email" | "reset_password",
    secret: string,
  ) {
    const lifetime = purpose === "verify_email" ? 86400000 : 1800000;
    return {
      to: mail,
      purpose,
      link: `${this.config!.publicOrigin}/#${purpose === "verify_email" ? "verify" : "reset"}=${secret}`,
      expiresAt: Date.now() + lifetime,
    };
  }
  async register(raw: unknown) {
    this.usableMail();
    const db = this.enabled(),
      start = performance.now();
    const b = body(raw, ["username", "email", "password"]),
      name = username(b.username!),
      mail = email(b.email!),
      pass = password(b.password!);
    this.limits.check([name, mail]);
    const phc = await hashPassword(pass),
      secret = opaqueToken();
    const message = this.message(mail, "verify_email", secret);
    const created = this.durableMail
      ? await db.call<boolean>("auth_mail_register(text,text,text,text,text)", [
          name,
          mail,
          phc,
          digest(secret),
          sealMail(message, this.config!.outboxKey!),
        ])
      : await db.call<boolean>("auth_register(text,text,text,text)", [
          name,
          mail,
          phc,
          digest(secret),
        ]);
    if (created) {
      if (this.durableMail) this.durableMail.kick();
      else this.mail!.enqueue(message);
    }
    await this.uniform(start);
    return { status: "accepted" as const }; // Identical for duplicate username/email; no account enumeration.
  }
  async requestToken(raw: unknown, purpose: "verify_email" | "reset_password") {
    this.usableMail();
    const db = this.enabled(),
      start = performance.now();
    const b = body(raw, ["email"]),
      mail = email(b.email!);
    this.limits.check([mail]);
    const secret = opaqueToken();
    const message = this.message(mail, purpose, secret);
    const issued = this.durableMail
      ? await db.call<boolean>("auth_mail_issue(text,text,text,text)", [
          mail,
          purpose,
          digest(secret),
          sealMail(message, this.config!.outboxKey!),
        ])
      : await db.call<boolean>("auth_issue_token(text,text,text)", [
          mail,
          purpose,
          digest(secret),
        ]);
    if (issued) {
      if (this.durableMail) this.durableMail.kick();
      else this.mail!.enqueue(message);
    }
    await this.uniform(start);
    return { status: "accepted" as const };
  }
  private setCookies(
    response: AuthResponse,
    secret: string,
    csrf: string,
    user: UserSession,
  ) {
    const common = {
      path: "/",
      secure: this.config!.secure,
      sameSite: "lax",
      maxAge: Math.max(0, Date.parse(user.expiresAt) - Date.now()),
    };
    response.cookie(this.config!.sessionCookie, secret, {
      ...common,
      httpOnly: true,
    });
    response.cookie(this.config!.csrfCookie, csrf, {
      ...common,
      httpOnly: false,
    });
  }
  private clearCookies(response: AuthResponse) {
    const options = { path: "/", secure: this.config!.secure, sameSite: "lax" };
    response.clearCookie(this.config!.sessionCookie, {
      ...options,
      httpOnly: true,
    });
    response.clearCookie(this.config!.csrfCookie, {
      ...options,
      httpOnly: false,
    });
  }
  async login(raw: unknown, request: AuthRequest, response: AuthResponse) {
    const db = this.enabled(),
      start = performance.now(),
      b = body(raw, ["identity", "password"]);
    const id = b.identity!.includes("@")
      ? email(b.identity!)
      : username(b.identity!);
    const pass = password(b.password!);
    this.limits.check([id]);
    const credential = await db.call<{
      id: string;
      passwordHash: string;
    } | null>("auth_credentials(text)", [id]);
    const hash =
      credential && approvedHash(credential.passwordHash)
        ? credential.passwordHash
        : this.dummy;
    const match = await checkPassword(hash, pass);
    let user: UserSession | null = null;
    const secret = opaqueToken(),
      csrf = opaqueToken();
    if (credential && match)
      user = await db.call<UserSession | null>(
        "auth_create_session(uuid,text,text,text)",
        [credential.id, credential.passwordHash, digest(secret), digest(csrf)],
      );
    await this.uniform(start);
    if (!user) throw new UnauthorizedException();
    // An already authenticated browser session is revoked on successful login (fixation/account switch).
    const old = cookie(request.headers, this.config!.sessionCookie),
      oldCsrf = cookie(request.headers, this.config!.csrfCookie);
    if (old && oldCsrf)
      await db.call("auth_revoke_sessions(text,text,boolean)", [
        digest(old),
        digest(oldCsrf),
        false,
      ]);
    this.setCookies(response, secret, csrf, user);
    return user;
  }
  async me(request: AuthRequest): Promise<UserSession> {
    const secret = this.config
      ? cookie(request.headers, this.config.sessionCookie)
      : undefined;
    if (!secret) throw new UnauthorizedException();
    this.boundary(request, false);
    const found = await this.enabled().call<
      (UserSession & { csrfHash: string }) | null
    >("auth_session_lookup(text)", [digest(secret)]);
    if (!found) throw new UnauthorizedException();
    const { id, username, email, emailVerified, expiresAt } = found;
    return { id, username, email, emailVerified, expiresAt };
  }
  // Internal trusted-session boundary reused by private resource controllers. Never serialize secrets.
  async resourceSession(request: AuthRequest, mutation: boolean) {
    if (mutation) {
      this.boundary(request, true);
      return this.mutationSession(request);
    }
    await this.me(request);
    return {
      secret: cookie(request.headers, this.config!.sessionCookie)!,
      csrf: undefined,
    };
  }
  private async mutationSession(request: AuthRequest) {
    const secret = this.config
      ? cookie(request.headers, this.config.sessionCookie)
      : undefined;
    if (!secret) throw new UnauthorizedException();
    const found = await this.enabled().call<
      (UserSession & { csrfHash: string }) | null
    >("auth_session_lookup(text)", [digest(secret)]);
    if (!found) throw new UnauthorizedException();
    const csrf = request.headers["x-csrf-token"];
    if (!validToken(csrf) || !sameDigest(digest(csrf), found.csrfHash))
      throw new ForbiddenException();
    return { secret, csrf };
  }
  async refresh(raw: unknown, request: AuthRequest, response: AuthResponse) {
    body(raw, []);
    const old = await this.mutationSession(request),
      secret = opaqueToken(),
      csrf = opaqueToken();
    const user = await this.enabled().call<UserSession | null>(
      "auth_rotate_session(text,text,text,text)",
      [digest(old.secret), digest(old.csrf), digest(secret), digest(csrf)],
    );
    if (!user) throw new UnauthorizedException();
    this.setCookies(response, secret, csrf, user);
    return user;
  }
  async revoke(
    raw: unknown,
    request: AuthRequest,
    response: AuthResponse,
    all = false,
  ) {
    body(raw, []);
    const { secret, csrf } = await this.mutationSession(request);
    if (
      !(await this.enabled().call<boolean>(
        "auth_revoke_sessions(text,text,boolean)",
        [digest(secret), digest(csrf), all],
      ))
    )
      throw new UnauthorizedException();
    this.clearCookies(response);
  }
  async exportAccount(raw: unknown, request: AuthRequest) {
    const b = body(raw, ["section", "cursor"], ["section"]);
    if (
      ![
        "account",
        "dashboards",
        "dashboard_revisions",
        "shares",
        "formulas",
        "formula_versions",
        "manifests",
      ].includes(b.section!) ||
      (b.cursor !== undefined &&
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
          b.cursor,
        ))
    )
      throw new BadRequestException();
    const { secret } = await this.mutationSession(request);
    const page = await this.enabled().call<{
      section: string;
      items: Record<string, unknown>[];
      nextCursor: string | null;
    } | null>("auth_account_export(text,text,text)", [
      digest(secret),
      b.section,
      b.cursor ?? null,
    ]);
    if (!page) throw new UnauthorizedException();
    return page;
  }
  async closeAccount(
    raw: unknown,
    request: AuthRequest,
    response: AuthResponse,
  ) {
    const b = body(raw, ["password"]),
      pass = password(b.password!);
    const { secret, csrf } = await this.mutationSession(request);
    const user = await this.me(request);
    this.limits.check([user.id]);
    const credential = await this.enabled().call<{
      passwordHash: string;
    } | null>("auth_credentials(text)", [user.email]);
    if (
      !credential ||
      !approvedHash(credential.passwordHash) ||
      !(await checkPassword(credential.passwordHash, pass))
    )
      throw new UnauthorizedException();
    if (
      !(await this.enabled().call<boolean>(
        "auth_close_account(text,text,text)",
        [digest(secret), digest(csrf), credential.passwordHash],
      ))
    )
      throw new UnauthorizedException();
    this.clearCookies(response);
  }
  async consume(
    raw: unknown,
    purpose: "verify_email" | "reset_password",
    response: AuthResponse,
  ) {
    const b = body(
        raw,
        purpose === "verify_email" ? ["token"] : ["token", "password"],
      ),
      secret = token(b.token!);
    this.limits.check(["token:" + digest(secret)]);
    const phc =
      purpose === "reset_password"
        ? await hashPassword(password(b.password!))
        : null;
    if (
      !(await this.enabled().call<boolean>(
        "auth_consume_token(text,text,text)",
        [digest(secret), purpose, phc],
      ))
    )
      throw new BadRequestException();
    if (purpose === "reset_password") this.clearCookies(response);
  }
}
