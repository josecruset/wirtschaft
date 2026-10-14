import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { hash, verify, Algorithm, Version } from "@node-rs/argon2";
export const opaqueToken = () => randomBytes(32).toString("base64url");
export const digest = (token: string) =>
  createHash("sha256").update(token).digest("hex");
export const validToken = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[A-Za-z0-9_-]{43}$/.test(value) &&
  Buffer.from(value, "base64url").toString("base64url") === value;
export const hashPassword = (password: string) =>
  hash(password, {
    algorithm: Algorithm.Argon2id,
    version: Version.V0x13,
    memoryCost: 65536,
    timeCost: 3,
    parallelism: 1,
    outputLen: 32,
  });
export const approvedHash = (phc: string) =>
  /^\$argon2id\$v=19\$m=65536,t=3,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/.test(
    phc,
  );
export const checkPassword = async (phc: string, password: string) =>
  approvedHash(phc) && (await verify(phc, password).catch(() => false));
export const sameDigest = (a: string, b: string) =>
  /^[a-f0-9]{64}$/.test(a) &&
  /^[a-f0-9]{64}$/.test(b) &&
  timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
