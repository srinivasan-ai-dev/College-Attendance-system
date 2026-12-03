import { PrismaClient } from "@prisma/client";

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === "development" ? ["error", "warn"] : ["error"],
  });

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}

export interface CachedSystemConfig {
  collegeName: string;
  cutoffTime: string;
  deptMap: Record<string, string>;
}

const DEFAULT_DEPT_MAP: Record<string, string> = {
  "104": "CSE",
  "106": "ECE",
  "135": "GEO",
  "243": "AI",
  "114": "MECH",
};

let configCache: { data: CachedSystemConfig; expiresAt: number } | null = null;

export async function getSystemConfigCached(): Promise<CachedSystemConfig> {
  const now = Date.now();
  if (configCache && configCache.expiresAt > now) {
    return configCache.data;
  }

  const row = await prisma.systemConfig.findUnique({ where: { id: 1 } });
  const data: CachedSystemConfig = {
    collegeName: row?.collegeName ?? "Anna University Regional Campus",
    cutoffTime: row?.cutoffTime ?? "09:00",
    deptMap:
      row?.deptMapJson && typeof row.deptMapJson === "object"
        ? (row.deptMapJson as Record<string, string>)
        : DEFAULT_DEPT_MAP,
  };

  configCache = { data, expiresAt: now + 30_000 };
  return data;
}

export function invalidateSystemConfigCache(): void {
  configCache = null;
}
