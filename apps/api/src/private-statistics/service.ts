import { NotFoundException } from "@nestjs/common";
import {
  constants,
  openSync,
  fstatSync,
  readFileSync,
  closeSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { AuthService, type AuthRequest } from "../auth/service";
import type { PrivateStatisticsDto } from "./dto";
const month = /^(19|20)[0-9]{2}-(0[1-9]|1[0-2])$/;
const names = [
  ["Geschäftsklima Deutschland", "climate", "Index 2015 = 100"],
  ["Aktuelle Geschäftslage", "climate", "Index 2015 = 100"],
  ["Geschäftserwartungen", "climate", "Index 2015 = 100"],
  ["Verarbeitendes Gewerbe", "sectors", "Saldo in Prozentpunkten"],
  ["Dienstleistungen", "sectors", "Saldo in Prozentpunkten"],
  ["Handel", "sectors", "Saldo in Prozentpunkten"],
  ["Bauhauptgewerbe", "sectors", "Saldo in Prozentpunkten"],
  ["Beschäftigungsbarometer Deutschland", "employment", "Index 2015 = 100"],
  [
    "Exporterwartungen im verarbeitenden Gewerbe",
    "exports",
    "Saldo in Prozentpunkten",
  ],
];
const blocked = [
  {
    name: "ISM Manufacturing PMI – USA",
    provider: "Institute for Supply Management",
    source:
      "https://www.ismworld.org/supply-management-news-and-reports/reports/ism-pmi-reports/",
  },
  {
    name: "Germany Manufacturing PMI",
    provider: "S&P Global",
    source:
      "https://www.spglobal.com/market-intelligence/en/solutions/products/pmi",
  },
  {
    name: "Spain Manufacturing PMI",
    provider: "S&P Global",
    source:
      "https://www.spglobal.com/market-intelligence/en/solutions/products/pmi",
  },
].map((s) => ({
  ...s,
  status: "blocked_rights" as const,
  imported: false as const,
  enabled: false as const,
}));
function check(condition: unknown): asserts condition {
  if (!condition)
    throw new Error("Invalid protected private statistics snapshot");
}
export function readPrivateSnapshot(file: string): {
  ownerId: string;
  data: PrivateStatisticsDto;
} {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  let bytes: Buffer;
  try {
    const stat = fstatSync(fd);
    check(
      stat.isFile() &&
        stat.size > 0 &&
        stat.size <= 1024 * 1024 &&
        (stat.mode & 0o077) === 0,
    );
    check(!process.getuid || stat.uid === process.getuid());
    bytes = readFileSync(fd);
    check(bytes.length === stat.size);
  } finally {
    closeSync(fd);
  }
  const raw = JSON.parse(bytes.toString("utf8"));
  check(/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(raw.ownerId));
  check(
    raw.publisher === "ifo Institut, München" && month.test(raw.fileVintage),
  );
  check(
    typeof raw.retrievedAt === "string" &&
      Number.isFinite(Date.parse(raw.retrievedAt)),
  );
  check(Array.isArray(raw.sources) && raw.sources.length === 3);
  const sources = raw.sources.map((s: Record<string, unknown>) => {
    check(
      typeof s.file === "string" &&
        /^(gsk|empl|export)-d-[0-9]{6}\.xlsx$/.test(s.file),
    );
    check(
      s.url ===
        `https://www.ifo.de/sites/default/files/secure/timeseries/${s.file}`,
    );
    check(typeof s.sha256 === "string" && /^[a-f0-9]{64}$/.test(s.sha256));
    return { file: s.file, url: s.url as string, sha256: s.sha256 };
  });
  check(new Set(sources.map((s: { url: string }) => s.url)).size === 3);
  check(Array.isArray(raw.series) && raw.series.length === 9);
  const series = raw.series.map((s: Record<string, unknown>, i: number) => {
    check(
      s.name === names[i]![0] &&
        s.group === names[i]![1] &&
        s.unit === names[i]![2],
    );
    check(
      typeof s.sheet === "string" &&
        s.sheet.length > 0 &&
        s.sheet.length <= 100,
    );
    check(
      Number.isInteger(s.column) &&
        Number(s.column) >= 1 &&
        Number(s.column) <= 50,
    );
    check(sources.some((v: { url: string }) => v.url === s.source));
    check(Array.isArray(s.data) && s.data.length > 0 && s.data.length <= 1200);
    let previous = "";
    const data = s.data.map((p: Record<string, unknown>) => {
      check(
        typeof p.month === "string" &&
          month.test(p.month) &&
          p.month > previous &&
          p.month <= raw.fileVintage,
      );
      check(
        typeof p.value === "string" &&
          p.value.length <= 40 &&
          /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/.test(
            p.value,
          ) &&
          Number.isFinite(Number(p.value)) &&
          Math.abs(Number(p.value)) < 10000,
      );
      previous = p.month;
      return { month: p.month, value: p.value };
    });
    return {
      name: s.name as string,
      group: s.group as string,
      unit: s.unit as string,
      source: s.source as string,
      sheet: s.sheet,
      column: Number(s.column),
      data,
    };
  });
  return {
    ownerId: raw.ownerId,
    data: {
      publisher: raw.publisher,
      fileVintage: raw.fileVintage,
      retrievedAt: raw.retrievedAt,
      purpose:
        "Ausschließlich persönliche Information; keine Veröffentlichung oder Weitergabe.",
      snapshotSha256: createHash("sha256").update(bytes).digest("hex"),
      sources,
      series,
      blocked,
    },
  };
}
export class PrivateStatisticsService {
  private snapshot?: ReturnType<typeof readPrivateSnapshot>;
  constructor(
    private readonly auth: AuthService,
    private readonly file?: string,
  ) {}
  onModuleInit() {
    if (this.file) {
      try {
        this.snapshot = readPrivateSnapshot(this.file);
      } catch {
        throw new Error(
          "Protected private statistics configuration unavailable or invalid",
        );
      }
    }
  }
  async read(request: AuthRequest): Promise<PrivateStatisticsDto> {
    // Resolve a current, verified, non-closed session on every read, before checking configuration.
    const user = await this.auth.me(request);
    if (
      !this.snapshot ||
      !user.emailVerified ||
      user.id !== this.snapshot.ownerId
    )
      throw new NotFoundException();
    return this.snapshot.data;
  }
}
