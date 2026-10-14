import { ApiProperty } from "@nestjs/swagger";
export class RegisterDto {
  @ApiProperty({
    type: String,
    minLength: 3,
    maxLength: 40,
    description:
      "Trimmed NFKC-normalized ASCII username; case-insensitive unique.",
  })
  username!: string;
  @ApiProperty({
    type: String,
    format: "email",
    maxLength: 254,
    description:
      "Trimmed lowercase ASCII email; case-insensitive unique. No provider-specific alias rewriting.",
  })
  email!: string;
  @ApiProperty({
    type: String,
    minLength: 12,
    maxLength: 128,
    writeOnly: true,
    description:
      "Unmodified Unicode password, at most 512 UTF-8 bytes. Argon2id 64MiB/t3/p1.",
  })
  password!: string;
}
export class LoginDto {
  @ApiProperty({ type: String, minLength: 3, maxLength: 254 })
  identity!: string;
  @ApiProperty({ type: String, minLength: 12, maxLength: 128, writeOnly: true })
  password!: string;
}
export class EmailDto {
  @ApiProperty({ type: String, format: "email", maxLength: 254 })
  email!: string;
}
export class OneTimeTokenDto {
  @ApiProperty({
    type: String,
    minLength: 43,
    maxLength: 43,
    pattern: "^[A-Za-z0-9_-]{43}$",
    writeOnly: true,
    description:
      "Single-use high-entropy token received privately by email; never returned by an API or logged.",
  })
  token!: string;
}
export class ResetPasswordDto extends OneTimeTokenDto {
  @ApiProperty({ type: String, minLength: 12, maxLength: 128, writeOnly: true })
  password!: string;
}
export class EmptyAuthDto {}
export class AcceptedDto {
  @ApiProperty({ enum: ["accepted"] }) status!: string;
}
export class UserSessionDto {
  @ApiProperty({ type: String, format: "uuid" }) id!: string;
  @ApiProperty({ type: String }) username!: string;
  @ApiProperty({
    type: String,
    format: "email",
    description:
      "Owner-only account email; excluded from public statistics responses.",
  })
  email!: string;
  @ApiProperty({ type: Boolean }) emailVerified!: boolean;
  @ApiProperty({ type: String, format: "date-time" }) expiresAt!: string;
}
