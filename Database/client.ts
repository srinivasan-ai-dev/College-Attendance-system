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

export interface CachedTenantConfig {
  id: string;
  slug: string;
  collegeName: string;
  cutoffTime: string;
  deptMap: Record<string, string>;
  plan: string;
  maxStudents: number;
  maxUsers: number;
  isActive: boolean;
  expiresAt: string | null;
}

export const DEFAULT_TENANT_DEPT_MAP: Record<string, string> = {
  "104": "CSE",
  "106": "ECE",
  "135": "GEO",
  "243": "AI",
  "114": "MECH",
};

const tenantConfigCache = new Map<
  string,
  { data: CachedTenantConfig; expiresAt: number }
>();

const sessionStatusCache = new Map<
  string,
  { active: boolean; expiresAt: number; lastTouchAt: number }
>();

export async function getTenantConfigCached(
  tenantId: string
): Promise<CachedTenantConfig | null> {
  if (!tenantId) return null;

  const now = Date.now();
  const hit = tenantConfigCache.get(tenantId);
  if (hit && hit.expiresAt > now) {
    return hit.data;
  }

  const row = await prisma.tenant.findUnique({ where: { id: tenantId } });
  if (!row) {
    tenantConfigCache.delete(tenantId);
    return null;
  }

  const data: CachedTenantConfig = {
    id: row.id,
    slug: row.slug,
    collegeName: row.name,
    cutoffTime: row.cutoffTime,
    deptMap:
      row.deptMapJson && typeof row.deptMapJson === "object"
        ? (row.deptMapJson as Record<string, string>)
        : DEFAULT_TENANT_DEPT_MAP,
    plan: row.plan,
    maxStudents: row.maxStudents,
    maxUsers: row.maxUsers,
    isActive: row.isActive,
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
  };

  tenantConfigCache.set(tenantId, { data, expiresAt: now + 15_000 });
  return data;
}

export function invalidateTenantConfigCache(tenantId?: string): void {
  if (tenantId) {
    tenantConfigCache.delete(tenantId);
  } else {
    tenantConfigCache.clear();
  }
}

export function isTenantActive(config: CachedTenantConfig | null): boolean {
  if (!config || !config.isActive) return false;
  if (config.expiresAt && new Date(config.expiresAt).getTime() <= Date.now()) {
    return false;
  }
  return true;
}

/**
 * Verifies a server-side session ID with a short 3s cache so device revocations
 * take effect almost immediately across serverless requests, while updating lastSeenAt cleanly.
 */
export async function isSessionActiveCached(
  sessionId?: string | null
): Promise<boolean> {
  if (!sessionId) return false;

  const now = Date.now();
  const cached = sessionStatusCache.get(sessionId);
  if (cached && cached.expiresAt > now) {
    if (cached.active && now - cached.lastTouchAt > 60_000) {
      cached.lastTouchAt = now;
      prisma.session
        .update({
          where: { id: sessionId },
          data: { lastSeenAt: new Date(now) },
        })
        .catch(() => {});
    }
    return cached.active;
  }

  const row = await prisma.session.findUnique({
    where: { id: sessionId },
    select: { revokedAt: true, expiresAt: true, lastSeenAt: true },
  });

  const active = Boolean(
    row && !row.revokedAt && row.expiresAt.getTime() > now
  );

  sessionStatusCache.set(sessionId, {
    active,
    expiresAt: now + 3_000,
    lastTouchAt: row?.lastSeenAt.getTime() || now,
  });

  if (active && row && now - row.lastSeenAt.getTime() > 60_000) {
    prisma.session
      .update({
        where: { id: sessionId },
        data: { lastSeenAt: new Date(now) },
      })
      .catch(() => {});
  }

  return active;
}

export function invalidateSessionCache(sessionId?: string): void {
  if (sessionId) {
    sessionStatusCache.delete(sessionId);
  } else {
    sessionStatusCache.clear();
  }
}

const TENANT_SCOPED_MODELS = new Set([
  "User",
  "Session",
  "Department",
  "Student",
  "GraduatedStudent",
  "LateEntry",
  "AuditLog",
]);

function injectTenantIntoData(
  data: unknown,
  tenantId: string
): Record<string, unknown> | Array<Record<string, unknown>> {
  if (Array.isArray(data)) {
    return data.map((item) => ({
      ...(item as Record<string, unknown>),
      tenantId,
    }));
  }
  return {
    ...((data as Record<string, unknown>) || {}),
    tenantId,
  };
}

function assertCompoundWhereHasTenant(
  where: Record<string, unknown>,
  tenantId: string
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...where };

  for (const key of Object.keys(next)) {
    if (key.startsWith("tenantId_") && next[key] && typeof next[key] === "object") {
      next[key] = {
        ...(next[key] as Record<string, unknown>),
        tenantId,
      };
      return next;
    }
  }

  next.tenantId = tenantId;
  return next;
}

/**
 * Returns a tenant-isolated Prisma client extension.
 * Automatically injects & verifies `tenantId` on EVERY read, count, create, update, and delete
 * so cross-tenant data access is prevented even if a caller omits `tenantId`.
 */
export function getTenantDb(tenantId: string) {
  if (!tenantId || !tenantId.trim()) {
    throw new Error("Tenant isolation violation: missing tenantId");
  }

  return prisma.$extends({
    name: `tenant-isolation-${tenantId}`,
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          if (model === "Tenant") {
            const safeArgs = (args || {}) as Record<string, unknown>;
            if (
              operation === "findUnique" ||
              operation === "findUniqueOrThrow" ||
              operation === "findFirst" ||
              operation === "findFirstOrThrow"
            ) {
              safeArgs.where = {
                ...((safeArgs.where as Record<string, unknown>) || {}),
                id: tenantId,
              };
              return query(safeArgs);
            }
            if (operation === "update") {
              safeArgs.where = { id: tenantId };
              if (safeArgs.data && typeof safeArgs.data === "object") {
                const d = { ...(safeArgs.data as Record<string, unknown>) };
                delete d.id;
                delete d.slug;
                delete d.plan;
                delete d.maxStudents;
                delete d.maxUsers;
                delete d.isActive;
                delete d.expiresAt;
                safeArgs.data = d;
              }
              return query(safeArgs);
            }
            throw new Error(
              `Tenant isolation violation: operation '${operation}' on Tenant is restricted`
            );
          }

          if (!TENANT_SCOPED_MODELS.has(model)) {
            return query(args);
          }

          const safeArgs = (args || {}) as Record<string, unknown>;

          if (
            operation === "create" ||
            operation === "createMany" ||
            operation === "createManyAndReturn"
          ) {
            safeArgs.data = injectTenantIntoData(safeArgs.data, tenantId);
            return query(safeArgs);
          }

          if (operation === "upsert") {
            safeArgs.where = assertCompoundWhereHasTenant(
              (safeArgs.where as Record<string, unknown>) || {},
              tenantId
            );
            safeArgs.create = injectTenantIntoData(safeArgs.create, tenantId);
            if (safeArgs.update && typeof safeArgs.update === "object") {
              safeArgs.update = {
                ...(safeArgs.update as Record<string, unknown>),
                tenantId,
              };
            }
            return query(safeArgs);
          }

          if (
            operation === "findUnique" ||
            operation === "findUniqueOrThrow" ||
            operation === "update" ||
            operation === "delete"
          ) {
            safeArgs.where = assertCompoundWhereHasTenant(
              (safeArgs.where as Record<string, unknown>) || {},
              tenantId
            );
            if (
              operation === "update" &&
              safeArgs.data &&
              typeof safeArgs.data === "object"
            ) {
              safeArgs.data = {
                ...(safeArgs.data as Record<string, unknown>),
                tenantId,
              };
            }
            return query(safeArgs);
          }

          safeArgs.where = {
            ...((safeArgs.where as Record<string, unknown>) || {}),
            tenantId,
          };
          if (
            operation === "updateMany" &&
            safeArgs.data &&
            typeof safeArgs.data === "object"
          ) {
            safeArgs.data = {
              ...(safeArgs.data as Record<string, unknown>),
              tenantId,
            };
          }
          return query(safeArgs);
        },
      },
    },
  });
}

export type TenantPrismaClient = ReturnType<typeof getTenantDb>;
