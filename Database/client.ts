import { PrismaClient } from "@prisma/client";

function buildPoolerSafeUrl(): string | undefined {
  const raw = process.env.DATABASE_URL;
  if (!raw) return undefined;
  try {
    const u = new URL(raw);
    const isPooler =
      u.hostname.includes("-pooler") ||
      u.port === "6543" ||
      u.port === "6432" ||
      u.searchParams.get("pgbouncer") === "true";

    if (isPooler) {
      if (!u.searchParams.has("pgbouncer")) {
        u.searchParams.set("pgbouncer", "true");
      }
      if (!u.searchParams.has("connection_limit")) {
        u.searchParams.set("connection_limit", "1");
      }
      if (!u.searchParams.has("connect_timeout")) {
        u.searchParams.set("connect_timeout", "15");
      }
      if (!u.searchParams.has("pool_timeout")) {
        u.searchParams.set("pool_timeout", "15");
      }
    }
    return u.toString();
  } catch {
    return raw;
  }
}

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

const safeDbUrl = buildPoolerSafeUrl();

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    ...(safeDbUrl ? { datasources: { db: { url: safeDbUrl } } } : {}),
    log: process.env.NODE_ENV === "development" ? ["error", "warn"] : ["error"],
  });

// Persist singleton across chunk reloads in both development and serverless production
if (!globalForPrisma.prisma) {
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

const MAX_CACHE_ENTRIES = 5000;
const tenantConfigCache = new Map<
  string,
  { data: CachedTenantConfig; expiresAt: number }
>();

const sessionStatusCache = new Map<
  string,
  { active: boolean; expiresAt: number; lastTouchAt: number }
>();

function pruneCache<V extends { expiresAt: number }>(
  map: Map<string, V>,
  now: number
): void {
  if (map.size < MAX_CACHE_ENTRIES) return;
  for (const [k, v] of map.entries()) {
    if (v.expiresAt <= now) {
      map.delete(k);
    }
  }
  while (map.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = map.keys().next().value;
    if (!oldestKey) break;
    map.delete(oldestKey);
  }
}

async function upstashCacheCmd(
  args: Array<string | number>
): Promise<unknown | null> {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(args),
      cache: "no-store",
      signal: AbortSignal.timeout(500),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { result?: unknown };
    return json.result ?? null;
  } catch {
    return null;
  }
}

export async function getTenantConfigCached(
  tenantId: string,
  options?: { bypassCache?: boolean }
): Promise<CachedTenantConfig | null> {
  if (!tenantId) return null;

  const now = Date.now();
  if (!options?.bypassCache) {
    const hit = tenantConfigCache.get(tenantId);
    if (hit && hit.expiresAt > now) {
      return hit.data;
    }

    if (
      process.env.UPSTASH_REDIS_REST_URL &&
      process.env.UPSTASH_REDIS_REST_TOKEN
    ) {
      const raw = await upstashCacheCmd(["GET", `cache:tenant:${tenantId}`]);
      if (typeof raw === "string") {
        try {
          const parsed = JSON.parse(raw) as CachedTenantConfig;
          pruneCache(tenantConfigCache, now);
          tenantConfigCache.set(tenantId, { data: parsed, expiresAt: now + 10_000 });
          return parsed;
        } catch {
          // Fallback to DB
        }
      }
    }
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

  pruneCache(tenantConfigCache, now);
  tenantConfigCache.set(tenantId, { data, expiresAt: now + 10_000 });
  if (
    process.env.UPSTASH_REDIS_REST_URL &&
    process.env.UPSTASH_REDIS_REST_TOKEN
  ) {
    upstashCacheCmd([
      "SET",
      `cache:tenant:${tenantId}`,
      JSON.stringify(data),
      "EX",
      10,
    ]).catch(() => {});
  }
  return data;
}

export async function invalidateTenantConfigCache(
  tenantId?: string
): Promise<void> {
  if (tenantId) {
    tenantConfigCache.delete(tenantId);
    if (
      process.env.UPSTASH_REDIS_REST_URL &&
      process.env.UPSTASH_REDIS_REST_TOKEN
    ) {
      await upstashCacheCmd(["DEL", `cache:tenant:${tenantId}`]).catch(
        () => {}
      );
    }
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
 * Verifies a server-side session ID.
 * Uses a 5s local read cache + Upstash revocation marker when configured,
 * or queries Postgres directly when bypassCache is true (writes/admin/SSR).
 */
export async function isSessionActiveCached(
  sessionId?: string | null,
  options?: { bypassCache?: boolean }
): Promise<boolean> {
  if (!sessionId) return false;

  const now = Date.now();
  const hasUpstash = Boolean(
    process.env.UPSTASH_REDIS_REST_URL &&
      process.env.UPSTASH_REDIS_REST_TOKEN
  );
  const checkRevokedMarker = () =>
    hasUpstash
      ? upstashCacheCmd(["GET", `revoked:session:${sessionId}`])
      : Promise.resolve(null);

  const cached = !options?.bypassCache ? sessionStatusCache.get(sessionId) : undefined;
  if (cached && cached.expiresAt > now) {
    const revokedMarker = await checkRevokedMarker();
    if (revokedMarker === "1") {
      sessionStatusCache.delete(sessionId);
      return false;
    }
    if (cached.active && now - cached.lastTouchAt > 300_000) {
      cached.lastTouchAt = now;
      void prisma.session
        .update({
          where: { id: sessionId },
          data: { lastSeenAt: new Date(now) },
        })
        .catch(() => {});
    }
    return cached.active;
  }

  const [revokedMarker, row] = await Promise.all([
    checkRevokedMarker(),
    prisma.session.findUnique({
      where: { id: sessionId },
      select: { revokedAt: true, expiresAt: true, lastSeenAt: true },
    }),
  ]);

  if (revokedMarker === "1") {
    sessionStatusCache.delete(sessionId);
    return false;
  }

  const active = Boolean(
    row && !row.revokedAt && row.expiresAt.getTime() > now
  );

  pruneCache(sessionStatusCache, now);
  sessionStatusCache.set(sessionId, {
    active,
    expiresAt: now + 5_000,
    lastTouchAt: row?.lastSeenAt.getTime() || now,
  });

  if (active && row && now - row.lastSeenAt.getTime() > 300_000) {
    void prisma.session
      .update({
        where: { id: sessionId },
        data: { lastSeenAt: new Date(now) },
      })
      .catch(() => {});
  }

  return active;
}

/**
 * Validates session + fetches tenant config in a SINGLE SQL query when cache
 * misses or bypassCache is requested.
 */
export async function getSessionAndTenantCached(
  sessionId?: string | null,
  tenantId?: string | null,
  options?: { bypassCache?: boolean }
): Promise<{ sessionValid: boolean; config: CachedTenantConfig | null }> {
  if (!sessionId || !tenantId) {
    return { sessionValid: false, config: null };
  }

  const now = Date.now();
  const hasUpstash = Boolean(
    process.env.UPSTASH_REDIS_REST_URL &&
      process.env.UPSTASH_REDIS_REST_TOKEN
  );
  const checkRevokedMarker = () =>
    hasUpstash
      ? upstashCacheCmd(["GET", `revoked:session:${sessionId}`])
      : Promise.resolve(null);

  const cachedSession = !options?.bypassCache ? sessionStatusCache.get(sessionId) : undefined;
  const cachedTenant = !options?.bypassCache ? tenantConfigCache.get(tenantId) : undefined;

  if (
    cachedSession &&
    cachedSession.expiresAt > now &&
    cachedTenant &&
    cachedTenant.expiresAt > now
  ) {
    const revokedMarker = await checkRevokedMarker();
    if (revokedMarker === "1") {
      sessionStatusCache.delete(sessionId);
      return { sessionValid: false, config: cachedTenant.data };
    }
    if (cachedSession.active && now - cachedSession.lastTouchAt > 300_000) {
      cachedSession.lastTouchAt = now;
      void prisma.session
        .update({
          where: { id: sessionId },
          data: { lastSeenAt: new Date(now) },
        })
        .catch(() => {});
    }
    return { sessionValid: cachedSession.active, config: cachedTenant.data };
  }

  const [revokedMarker, row] = await Promise.all([
    checkRevokedMarker(),
    prisma.session.findUnique({
      where: { id: sessionId },
      select: {
        tenantId: true,
        revokedAt: true,
        expiresAt: true,
        lastSeenAt: true,
        tenant: {
          select: {
            id: true,
            slug: true,
            name: true,
            cutoffTime: true,
            deptMapJson: true,
            plan: true,
            maxStudents: true,
            maxUsers: true,
            isActive: true,
            expiresAt: true,
          },
        },
      },
    }),
  ]);

  if (revokedMarker === "1") {
    sessionStatusCache.delete(sessionId);
    return { sessionValid: false, config: null };
  }

  const active = Boolean(
    row &&
      !row.revokedAt &&
      row.expiresAt.getTime() > now &&
      row.tenantId === tenantId
  );

  pruneCache(sessionStatusCache, now);
  sessionStatusCache.set(sessionId, {
    active,
    expiresAt: now + 5_000,
    lastTouchAt: row?.lastSeenAt.getTime() || now,
  });

  if (active && row && now - row.lastSeenAt.getTime() > 300_000) {
    void prisma.session
      .update({
        where: { id: sessionId },
        data: { lastSeenAt: new Date(now) },
      })
      .catch(() => {});
  }

  let config: CachedTenantConfig | null = null;
  if (row?.tenant && row.tenant.id === tenantId) {
    const t = row.tenant;
    config = {
      id: t.id,
      slug: t.slug,
      collegeName: t.name,
      cutoffTime: t.cutoffTime,
      deptMap:
        t.deptMapJson && typeof t.deptMapJson === "object"
          ? (t.deptMapJson as Record<string, string>)
          : DEFAULT_TENANT_DEPT_MAP,
      plan: t.plan,
      maxStudents: t.maxStudents,
      maxUsers: t.maxUsers,
      isActive: t.isActive,
      expiresAt: t.expiresAt ? t.expiresAt.toISOString() : null,
    };
    pruneCache(tenantConfigCache, now);
    tenantConfigCache.set(tenantId, { data: config, expiresAt: now + 10_000 });
  } else if (active) {
    config = await getTenantConfigCached(tenantId, options);
  }

  return { sessionValid: active, config };
}

export async function invalidateSessionCache(
  sessionId?: string
): Promise<void> {
  if (sessionId) {
    sessionStatusCache.delete(sessionId);
    if (
      process.env.UPSTASH_REDIS_REST_URL &&
      process.env.UPSTASH_REDIS_REST_TOKEN
    ) {
      await upstashCacheCmd([
        "SET",
        `revoked:session:${sessionId}`,
        "1",
        "EX",
        60,
      ]).catch(() => {});
    }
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

function enforceTenantOnDataNode(
  node: unknown,
  tenantId: string
): Record<string, unknown> {
  if (!node || typeof node !== "object" || Array.isArray(node)) {
    return { tenantId };
  }
  const src = node as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(src)) {
    // Block all nested Prisma relation mutations (connect/create/update/etc.)
    if (
      v &&
      typeof v === "object" &&
      !Array.isArray(v) &&
      !(v instanceof Date) &&
      ("connect" in v ||
        "create" in v ||
        "createMany" in v ||
        "connectOrCreate" in v ||
        "update" in v ||
        "updateMany" in v ||
        "upsert" in v ||
        "delete" in v ||
        "deleteMany" in v ||
        "set" in v ||
        "disconnect" in v)
    ) {
      throw new Error(
        `Tenant isolation violation: nested relation mutation on '${k}' is disallowed`
      );
    }
    out[k] = v;
  }
  out.tenantId = tenantId;
  return out;
}

function injectTenantIntoData(
  data: unknown,
  tenantId: string
): Record<string, unknown> | Array<Record<string, unknown>> {
  if (Array.isArray(data)) {
    return data.map((item) => enforceTenantOnDataNode(item, tenantId));
  }
  return enforceTenantOnDataNode(data, tenantId);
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

function buildTenantExtension(client: PrismaClient, tenantId: string) {
  const extended = client.$extends({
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
              // Block relation includes/selects on Tenant from reading unscoped data
              delete safeArgs.include;
              if (safeArgs.select && typeof safeArgs.select === "object") {
                const sel = { ...(safeArgs.select as Record<string, unknown>) };
                for (const rel of [
                  "users",
                  "departments",
                  "students",
                  "graduatedStudents",
                  "lateEntries",
                  "auditLogs",
                  "sessions",
                  "_count",
                ]) {
                  delete sel[rel];
                }
                safeArgs.select = sel;
              }
              return query(safeArgs);
            }
            if (operation === "update") {
              safeArgs.where = { id: tenantId };
              const rawData =
                (safeArgs.data as Record<string, unknown>) || {};
              // Strict allowlist: never allow plan/quota/suspension/slug/relation tampering
              const safeData: Record<string, unknown> = {};
              if (typeof rawData.name === "string") {
                safeData.name = rawData.name;
              }
              if (typeof rawData.cutoffTime === "string") {
                safeData.cutoffTime = rawData.cutoffTime;
              }
              if (rawData.deptMapJson !== undefined) {
                safeData.deptMapJson = rawData.deptMapJson;
              }
              safeArgs.data = safeData;
              delete safeArgs.include;
              delete safeArgs.select;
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
              safeArgs.update = enforceTenantOnDataNode(
                safeArgs.update,
                tenantId
              );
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
              safeArgs.data = enforceTenantOnDataNode(safeArgs.data, tenantId);
            }
            return query(safeArgs);
          }

          safeArgs.where = {
            ...((safeArgs.where as Record<string, unknown>) || {}),
            tenantId,
          };
          if (
            (operation === "updateMany" ||
              operation === "updateManyAndReturn") &&
            safeArgs.data &&
            typeof safeArgs.data === "object"
          ) {
            safeArgs.data = enforceTenantOnDataNode(safeArgs.data, tenantId);
          }
          return query(safeArgs);
        },
      },
    },
  });

  return extended;
}

export type TenantPrismaClient = ReturnType<typeof buildTenantExtension>;

/**
 * Returns a tenant-isolated Prisma client extension with $transaction support
 * and runtime rejection of raw SQL escape hatches.
 */
export function getTenantDb(tenantId: string): TenantPrismaClient {
  if (!tenantId || !tenantId.trim()) {
    throw new Error("Tenant isolation violation: missing tenantId");
  }

  const extended = buildTenantExtension(prisma, tenantId);

  // Runtime block on raw SQL calls from tenant-scoped clients
  const rawBlocked = () => {
    throw new Error("Tenant isolation violation: raw SQL disallowed");
  };
  Object.defineProperties(extended, {
    $queryRaw: { value: rawBlocked, configurable: true },
    $queryRawUnsafe: { value: rawBlocked, configurable: true },
    $executeRaw: { value: rawBlocked, configurable: true },
    $executeRawUnsafe: { value: rawBlocked, configurable: true },
  });

  return extended;
}
