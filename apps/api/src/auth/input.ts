import { BadRequestException } from "@nestjs/common";
import { validToken } from "./crypto";
export function body(
  raw: unknown,
  keys: string[],
  required: string[] = keys,
): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new BadRequestException();
  const value = raw as Record<string, unknown>;
  if (
    Object.keys(value).some(
      (k) => !keys.includes(k) || typeof value[k] !== "string",
    ) ||
    required.some((k) => typeof value[k] !== "string")
  )
    throw new BadRequestException();
  return value as Record<string, string>;
}
export function username(value: string) {
  const clean = value.trim().normalize("NFKC").toLowerCase();
  if (!/^[a-z0-9_-]{3,40}$/.test(clean)) throw new BadRequestException();
  return clean;
}
export function email(value: string) {
  const clean = value.trim().toLowerCase();
  if (
    clean.length > 254 ||
    clean.split("@")[0]!.length > 64 ||
    (clean.split("@")[1] ?? "").split(".").some((label) => label.length > 63) ||
    !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(
      clean,
    ) ||
    clean.startsWith(".") ||
    clean.split("@")[0]!.endsWith(".") ||
    clean.split("@")[0]!.includes("..")
  )
    throw new BadRequestException();
  return clean;
}
export function password(value: string) {
  if (
    value.length < 12 ||
    value.length > 128 ||
    Buffer.byteLength(value, "utf8") > 512
  )
    throw new BadRequestException();
  return value; // Do not trim/normalize/change the user's secret.
}
export function token(value: string) {
  if (!validToken(value)) throw new BadRequestException();
  return value;
}
