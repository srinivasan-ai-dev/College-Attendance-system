import bcrypt from "bcryptjs";
import { Role } from "@prisma/client";
import {
  DEFAULT_TENANT_DEPT_MAP,
  invalidateSessionCache,
  invalidateTenantConfigCache,
  prisma,
} from "../../Database/client";
import {
  getISTParts,
  isValidCutoffTime,
  sanitizeCsvUnsafeText,
} from "../shared/auParser";
import { ServiceError } from "../shared/httpServer";
import { mapPrismaError } from "../shared/prismaErrors";
import { assertValidPasswordInput } from "./auth.service";

const RESERVED_SLUGS = new Set([
  "platform",
  "ceo",
  "admin",
  "api",
  "login",
  "scan",
  "dashboard",
  "dean",
]);

function parseExpiryDate(raw: unknown): Date | null {
  if (raw === null || raw === undefined || raw === "") return null;
  if (typeof raw !== "string") {
    throw new ServiceError("Invalid expiry date", 400);
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Date-only input YYYY-MM-DD expires at end of day IST (23:59:59+05:30)
  const dateOnlyMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  const dt = dateOnlyMatch
    ? new Date(`${trimmed}T23:59:59+05:30`)
    : new Date(trimmed);

  if (Number.isNaN(dt.getTime())) {
    throw new ServiceError("Invalid expiry date", 400);
  }
  if (dateOnlyMatch) {
    const parts = getISTParts(dt);
    if (
      parts.year !== Number(dateOnlyMatch[1]) ||
      parts.month !== Number(dateOnlyMatch[2]) ||
      parts.day !== Number(dateOnlyMatch[3])
    ) {
      throw new ServiceError("Invalid calendar expiry date", 400);
    }
  }
  return dt;
}

async function writePlatformAudit(
  actorUsername: string,
  action: string,
  targetType: string,
  targetId: string | undefined,
  summary: string,
  extra?: Record<string, unknown>,
  tenantId: string | null = null
) {
  try {
    await prisma.auditLog.create({
      data: {
        tenantId,
        actorUsername,
        action,
        targetType,
        targetId: targetId ?? null,
        details: JSON.parse(JSON.stringify({ summary, ...(extra || {}) })),
      },
    });
  } catch (err) {
    console.error(`[ceo-audit] Failed to write ${action}:`, err);
  }
}

export const ceoService = {
  async getPlatformOverview() {
    const todayKey = getISTParts().dateKey;

    const [tenants, todayCountsRaw, platformLogs] = await Promise.all([
      prisma.tenant.findMany({
        orderBy: { createdAt: "desc" },
        include: {
          _count: {
            select: {
              users: true,
              students: true,
              graduatedStudents: true,
              lateEntries: true,
            },
          },
        },
      }),
      prisma.lateEntry.groupBy({
        by: ["tenantId"],
        where: { dateKey: todayKey },
        _count: { id: true },
      }),
      prisma.auditLog.findMany({
        where: { tenantId: null },
        orderBy: { createdAt: "desc" },
        take: 100,
      }),
    ]);

    const todayMap = new Map<string, number>();
    for (const row of todayCountsRaw) {
      todayMap.set(row.tenantId, row._count.id);
    }

    const nowMs = Date.now();
    const mappedTenants = tenants.map((t) => {
      const expired = Boolean(t.expiresAt && t.expiresAt.getTime() <= nowMs);
      return {
        id: t.id,
        slug: t.slug,
        name: t.name,
        cutoffTime: t.cutoffTime,
        plan: t.plan,
        maxStudents: t.maxStudents,
        maxUsers: t.maxUsers,
        isActive: t.isActive,
        isExpired: expired,
        expiresAt: t.expiresAt ? t.expiresAt.toISOString() : null,
        createdAt: t.createdAt.toISOString(),
        counts: {
          users: t._count.users,
          students: t._count.students,
          graduatedStudents: t._count.graduatedStudents,
          totalEntries: t._count.lateEntries,
          todayEntries: todayMap.get(t.id) || 0,
        },
      };
    });

    const summary = {
      totalTenants: mappedTenants.length,
      activeTenants: mappedTenants.filter((t) => t.isActive && !t.isExpired)
        .length,
      totalStudents: mappedTenants.reduce(
        (acc, t) => acc + t.counts.students,
        0
      ),
      totalUsers: mappedTenants.reduce((acc, t) => acc + t.counts.users, 0),
      todayScans: mappedTenants.reduce(
        (acc, t) => acc + t.counts.todayEntries,
        0
      ),
      totalScans: mappedTenants.reduce(
        (acc, t) => acc + t.counts.totalEntries,
        0
      ),
    };

    return {
      summary,
      tenants: mappedTenants,
      auditLogs: platformLogs.map((l) => ({
        ...l,
        createdAt: l.createdAt.toISOString(),
      })),
    };
  },

  async createTenant(
    actorUsername: string,
    input: {
      slug: string;
      name: string;
      cutoffTime?: string;
      plan?: string;
      maxStudents?: number;
      maxUsers?: number;
      expiresAt?: string | null;
      deptMapJson?: Record<string, string>;
      adminUsername: string;
      adminPassword: string;
    }
  ) {
    const slug = (input.slug || "").trim().toLowerCase();
    const name = sanitizeCsvUnsafeText(input.name || "");
    const adminUsername = sanitizeCsvUnsafeText(input.adminUsername || "");
    assertValidPasswordInput(input.adminPassword, 8);

    if (!/^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/.test(slug)) {
      throw new ServiceError(
        "College Code (slug) must be 3-32 lowercase letters, numbers, or hyphens",
        400
      );
    }
    if (RESERVED_SLUGS.has(slug)) {
      throw new ServiceError(`College Code '${slug}' is reserved`, 400);
    }
    if (!name || name.length < 3) {
      throw new ServiceError("College Name is required (min 3 characters)", 400);
    }
    if (!adminUsername || adminUsername.length < 2) {
      throw new ServiceError("Initial Super Admin username is required", 400);
    }

    if (input.cutoffTime !== undefined && !isValidCutoffTime(input.cutoffTime)) {
      throw new ServiceError("cutoffTime must be HH:MM (00:00–23:59)", 400);
    }
    const cutoffTime = input.cutoffTime || "09:00";
    const plan = ["FREE", "STANDARD", "ENTERPRISE"].includes(
      String(input.plan || "").toUpperCase()
    )
      ? String(input.plan).toUpperCase()
      : "STANDARD";

    const maxStudentsNum = Number(input.maxStudents ?? 10000);
    const maxUsersNum = Number(input.maxUsers ?? 50);
    if (!Number.isFinite(maxStudentsNum) || maxStudentsNum < 1) {
      throw new ServiceError("Invalid maxStudents value", 400);
    }
    if (!Number.isFinite(maxUsersNum) || maxUsersNum < 1) {
      throw new ServiceError("Invalid maxUsers value", 400);
    }
    const maxStudents = Math.min(500000, Math.round(maxStudentsNum));
    const maxUsers = Math.min(5000, Math.round(maxUsersNum));
    const expiresAt = parseExpiryDate(input.expiresAt);

    let deptMap: Record<string, string> = DEFAULT_TENANT_DEPT_MAP;
    if (
      input.deptMapJson &&
      typeof input.deptMapJson === "object" &&
      !Array.isArray(input.deptMapJson) &&
      Object.keys(input.deptMapJson).length > 0
    ) {
      const cleaned: Record<string, string> = {};
      const seenNames = new Set<string>();
      for (const [k, v] of Object.entries(input.deptMapJson)) {
        if (typeof v === "string" && /^\d{3}$/.test(k.trim())) {
          const cleanV = sanitizeCsvUnsafeText(v).toUpperCase().slice(0, 24);
          if (cleanV) {
            if (seenNames.has(cleanV)) {
              throw new ServiceError(
                `Duplicate department name '${cleanV}' across codes`,
                400
              );
            }
            seenNames.add(cleanV);
            cleaned[k.trim()] = cleanV;
          }
        }
      }
      if (Object.keys(cleaned).length > 0) deptMap = cleaned;
    }

    const existing = await prisma.tenant.findUnique({ where: { slug } });
    if (existing) {
      throw new ServiceError(`College Code '${slug}' already exists`, 409);
    }

    const passwordHash = await bcrypt.hash(input.adminPassword, 10);

    try {
      const created = await prisma.$transaction(async (tx) => {
        const tenant = await tx.tenant.create({
          data: {
            slug,
            name,
            cutoffTime,
            deptMapJson: deptMap,
            plan,
            maxStudents,
            maxUsers,
            isActive: true,
            expiresAt,
          },
        });

        const deptRows = Object.entries(deptMap).map(([code, dName]) => ({
          tenantId: tenant.id,
          code,
          name: dName,
          isActive: true,
        }));

        if (deptRows.length > 0) {
          await tx.department.createMany({
            data: deptRows,
            skipDuplicates: true,
          });
        }

        await tx.user.create({
          data: {
            tenantId: tenant.id,
            username: adminUsername,
            passwordHash,
            role: Role.SUPER_ADMIN,
            department: null,
          },
        });

        return tenant;
      });

      await Promise.all([
        writePlatformAudit(
          actorUsername,
          "CEO_CREATE_TENANT",
          "Tenant",
          created.slug,
          `Onboarded college '${created.name}' (slug='${created.slug}', plan=${created.plan}, admin='${adminUsername}')`,
          { tenantId: created.id, maxStudents, maxUsers }
        ),
        writePlatformAudit(
          actorUsername,
          "TENANT_PROVISIONED",
          "Tenant",
          created.slug,
          `Workspace provisioned for '${created.name}'`,
          undefined,
          created.id
        ),
      ]);

      return created;
    } catch (err) {
      mapPrismaError(err, { conflict: `College Code '${slug}' already exists` });
    }
  },

  async updateTenant(
    actorUsername: string,
    tenantId: string,
    input: {
      name?: string;
      plan?: string;
      maxStudents?: number;
      maxUsers?: number;
      isActive?: boolean;
      expiresAt?: string | null;
      cutoffTime?: string;
    }
  ) {
    if (!tenantId) throw new ServiceError("tenantId is required", 400);

    const current = await prisma.tenant.findUnique({ where: { id: tenantId } });
    if (!current) throw new ServiceError("College not found", 404);

    const data: {
      name?: string;
      plan?: string;
      maxStudents?: number;
      maxUsers?: number;
      isActive?: boolean;
      expiresAt?: Date | null;
      cutoffTime?: string;
    } = {};

    if (typeof input.name === "string" && input.name.trim()) {
      const cleanedName = sanitizeCsvUnsafeText(input.name);
      if (!cleanedName || cleanedName.length < 3) {
        throw new ServiceError("College Name must be at least 3 characters", 400);
      }
      data.name = cleanedName;
    }
    if (
      typeof input.plan === "string" &&
      ["FREE", "STANDARD", "ENTERPRISE"].includes(input.plan.toUpperCase())
    ) {
      data.plan = input.plan.toUpperCase();
    }
    if (input.maxStudents !== undefined) {
      if (
        !Number.isFinite(input.maxStudents) ||
        input.maxStudents < 1 ||
        input.maxStudents > 500000
      ) {
        throw new ServiceError(
          "maxStudents must be between 1 and 500,000",
          400
        );
      }
      data.maxStudents = Math.round(input.maxStudents);
    }
    if (input.maxUsers !== undefined) {
      if (
        !Number.isFinite(input.maxUsers) ||
        input.maxUsers < 1 ||
        input.maxUsers > 5000
      ) {
        throw new ServiceError("maxUsers must be between 1 and 5,000", 400);
      }
      data.maxUsers = Math.round(input.maxUsers);
    }
    if (typeof input.isActive === "boolean") {
      data.isActive = input.isActive;
    }
    if (input.expiresAt !== undefined) {
      data.expiresAt = parseExpiryDate(input.expiresAt);
    }
    if (input.cutoffTime !== undefined) {
      if (typeof input.cutoffTime !== "string" || !isValidCutoffTime(input.cutoffTime)) {
        throw new ServiceError("cutoffTime must be HH:MM (00:00–23:59)", 400);
      }
      data.cutoffTime = input.cutoffTime;
    }

    try {
      const updated = await prisma.tenant.update({
        where: { id: tenantId },
        data,
      });
      await invalidateTenantConfigCache(tenantId);

      const action =
        typeof input.isActive === "boolean" && input.isActive !== current.isActive
          ? input.isActive
            ? "CEO_ACTIVATE_TENANT"
            : "CEO_SUSPEND_TENANT"
          : "CEO_UPDATE_TENANT";

      await writePlatformAudit(
        actorUsername,
        action,
        "Tenant",
        updated.slug,
        `Updated '${updated.name}' (${updated.slug}): active=${updated.isActive}, plan=${updated.plan}, maxStudents=${updated.maxStudents}, maxUsers=${updated.maxUsers}`,
        data
      );

      return updated;
    } catch (err) {
      mapPrismaError(err, { notFound: "College not found" });
    }
  },

  async deleteTenant(
    actorUsername: string,
    tenantId: string,
    confirmSlug: string
  ) {
    if (!tenantId) throw new ServiceError("tenantId is required", 400);

    const existing = await prisma.tenant.findUnique({ where: { id: tenantId } });
    if (!existing) throw new ServiceError("College not found", 404);

    if (confirmSlug.trim().toLowerCase() !== existing.slug.toLowerCase()) {
      throw new ServiceError(
        `Confirmation mismatch: type '${existing.slug}' to confirm permanent deletion`,
        400
      );
    }

    try {
      const sessionIds = await prisma.$transaction(
        async (tx) => {
          const activeSessions = await tx.session.findMany({
            where: { tenantId, revokedAt: null },
            select: { id: true },
          });
          await tx.tenant.delete({ where: { id: tenantId } });
          return activeSessions.map((s) => s.id);
        },
        { timeout: 30000 }
      );

      await Promise.all([
        invalidateTenantConfigCache(tenantId),
        ...sessionIds.map((sid) => invalidateSessionCache(sid)),
      ]);

      await writePlatformAudit(
        actorUsername,
        "CEO_DELETE_TENANT",
        "Tenant",
        existing.slug,
        `Permanently deleted college '${existing.name}' (slug='${existing.slug}') and all isolated tenant data`
      );

      return { ok: true };
    } catch (err) {
      mapPrismaError(err, { notFound: "College not found" });
    }
  },

  async listTenantAdmins(tenantId: string) {
    if (!tenantId) throw new ServiceError("tenantId is required", 400);
    return prisma.user.findMany({
      where: {
        tenantId,
        role: { in: [Role.SUPER_ADMIN, Role.DEAN] },
      },
      select: {
        id: true,
        username: true,
        role: true,
        createdAt: true,
      },
      orderBy: [{ role: "desc" }, { username: "asc" }],
    });
  },

  async resetTenantAdminPassword(
    actorUsername: string,
    tenantId: string,
    userId: string,
    newPassword: string
  ) {
    if (!tenantId || !userId) {
      throw new ServiceError("tenantId and userId are required", 400);
    }

    const targetMeta = await prisma.user.findFirst({
      where: {
        id: userId,
        tenantId,
        role: { in: [Role.SUPER_ADMIN, Role.DEAN] },
      },
      select: { role: true },
    });
    if (!targetMeta) {
      throw new ServiceError(
        "Admin/Dean account not found for this college",
        404
      );
    }
    assertValidPasswordInput(
      newPassword,
      targetMeta.role === Role.SUPER_ADMIN ? 8 : 6
    );

    const passwordHash = await bcrypt.hash(newPassword, 10);

    try {
      const { target, revokedIds } = await prisma.$transaction(async (tx) => {
        const found = await tx.user.findFirst({
          where: {
            id: userId,
            tenantId,
            role: { in: [Role.SUPER_ADMIN, Role.DEAN] },
          },
          include: { tenant: { select: { slug: true, name: true } } },
        });
        if (!found) {
          throw new ServiceError(
            "Admin/Dean account not found for this college",
            404
          );
        }

        const activeSessions = await tx.session.findMany({
          where: { userId: found.id, revokedAt: null },
          select: { id: true },
        });

        await tx.user.update({
          where: { id: found.id },
          data: { passwordHash },
        });
        if (activeSessions.length > 0) {
          await tx.session.updateMany({
            where: { userId: found.id, revokedAt: null },
            data: { revokedAt: new Date() },
          });
        }

        return {
          target: found,
          revokedIds: activeSessions.map((s) => s.id),
        };
      });

      await Promise.all(revokedIds.map((sid) => invalidateSessionCache(sid)));

      const summary = `Platform CEO reset password for ${target.role} '${target.username}' at college '${target.tenant?.slug}'`;
      await Promise.all([
        writePlatformAudit(
          actorUsername,
          "CEO_RESET_ADMIN_PASSWORD",
          "User",
          `${target.tenant?.slug}/${target.username}`,
          summary
        ),
        writePlatformAudit(
          actorUsername,
          "CEO_RESET_ADMIN_PASSWORD",
          "User",
          target.username,
          summary,
          undefined,
          tenantId
        ),
      ]);

      return { ok: true };
    } catch (err) {
      mapPrismaError(err, { notFound: "Admin/Dean account not found" });
    }
  },
};
