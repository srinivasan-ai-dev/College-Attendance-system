import bcrypt from "bcryptjs";
import { Role } from "@prisma/client";
import {
  DEFAULT_TENANT_DEPT_MAP,
  invalidateSessionCache,
  invalidateTenantConfigCache,
  prisma,
} from "../../Database/client";
import { getISTParts } from "../shared/auParser";
import { ServiceError } from "../shared/httpServer";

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

async function writePlatformAudit(
  actorUsername: string,
  action: string,
  targetType: string,
  targetId: string | undefined,
  summary: string,
  extra?: Record<string, unknown>,
  tenantId: string | null = null
) {
  await prisma.auditLog
    .create({
      data: {
        tenantId,
        actorUsername,
        action,
        targetType,
        targetId: targetId ?? null,
        details: JSON.parse(JSON.stringify({ summary, ...(extra || {}) })),
      },
    })
    .catch(() => {});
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
        take: 40,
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
    const slug = input.slug.trim().toLowerCase();
    const name = input.name.trim();
    const adminUsername = input.adminUsername.trim();
    const adminPassword = input.adminPassword;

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
      throw new ServiceError("College Name is required", 400);
    }
    if (!adminUsername || adminPassword.length < 6) {
      throw new ServiceError(
        "Initial Super Admin username and password (min 6 chars) are required",
        400
      );
    }

    const existing = await prisma.tenant.findUnique({ where: { slug } });
    if (existing) {
      throw new ServiceError(`College Code '${slug}' already exists`, 409);
    }

    const cutoffTime =
      input.cutoffTime && /^\d{2}:\d{2}$/.test(input.cutoffTime)
        ? input.cutoffTime
        : "09:00";
    const plan = ["FREE", "STANDARD", "ENTERPRISE"].includes(
      String(input.plan || "").toUpperCase()
    )
      ? String(input.plan).toUpperCase()
      : "STANDARD";
    const maxStudents = Math.max(
      1,
      Math.min(500000, Math.round(Number(input.maxStudents) || 10000))
    );
    const maxUsers = Math.max(
      1,
      Math.min(5000, Math.round(Number(input.maxUsers) || 50))
    );
    const expiresAt =
      input.expiresAt && input.expiresAt.trim()
        ? new Date(input.expiresAt)
        : null;
    if (expiresAt && Number.isNaN(expiresAt.getTime())) {
      throw new ServiceError("Invalid expiry date", 400);
    }

    const deptMap =
      input.deptMapJson && Object.keys(input.deptMapJson).length > 0
        ? input.deptMapJson
        : DEFAULT_TENANT_DEPT_MAP;

    const passwordHash = await bcrypt.hash(adminPassword, 10);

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

      const deptRows = Object.entries(deptMap)
        .filter(([code, dName]) => code.trim() && dName.trim())
        .map(([code, dName]) => ({
          tenantId: tenant.id,
          code: code.trim(),
          name: String(dName).trim().toUpperCase(),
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
        `Platform CEO provisioned workspace for '${created.name}'`,
        undefined,
        created.id
      ),
    ]);

    return created;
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
      data.name = input.name.trim();
    }
    if (
      typeof input.plan === "string" &&
      ["FREE", "STANDARD", "ENTERPRISE"].includes(input.plan.toUpperCase())
    ) {
      data.plan = input.plan.toUpperCase();
    }
    if (typeof input.maxStudents === "number" && input.maxStudents >= 1) {
      data.maxStudents = Math.round(input.maxStudents);
    }
    if (typeof input.maxUsers === "number" && input.maxUsers >= 1) {
      data.maxUsers = Math.round(input.maxUsers);
    }
    if (typeof input.isActive === "boolean") {
      data.isActive = input.isActive;
    }
    if (input.expiresAt !== undefined) {
      if (input.expiresAt === null || input.expiresAt === "") {
        data.expiresAt = null;
      } else {
        const dt = new Date(input.expiresAt);
        if (Number.isNaN(dt.getTime())) {
          throw new ServiceError("Invalid expiry date", 400);
        }
        data.expiresAt = dt;
      }
    }
    if (
      typeof input.cutoffTime === "string" &&
      /^\d{2}:\d{2}$/.test(input.cutoffTime)
    ) {
      data.cutoffTime = input.cutoffTime;
    }

    const updated = await prisma.tenant.update({
      where: { id: tenantId },
      data,
    });
    invalidateTenantConfigCache(tenantId);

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

    await prisma.tenant.delete({ where: { id: tenantId } });
    invalidateTenantConfigCache(tenantId);

    await writePlatformAudit(
      actorUsername,
      "CEO_DELETE_TENANT",
      "Tenant",
      existing.slug,
      `Permanently deleted college '${existing.name}' (slug='${existing.slug}') and all isolated tenant data`
    );

    return { ok: true };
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
    if (!tenantId || !userId || newPassword.length < 6) {
      throw new ServiceError(
        "tenantId, userId, and password (min 6 chars) are required",
        400
      );
    }

    const target = await prisma.user.findFirst({
      where: {
        id: userId,
        tenantId,
        role: { in: [Role.SUPER_ADMIN, Role.DEAN] },
      },
      include: { tenant: { select: { slug: true, name: true } } },
    });
    if (!target) {
      throw new ServiceError("Admin/Dean account not found for this college", 404);
    }

    const passwordHash = await bcrypt.hash(newPassword, 10);
    const activeSessions = await prisma.session.findMany({
      where: { userId: target.id, revokedAt: null },
      select: { id: true },
    });

    await Promise.all([
      prisma.user.update({
        where: { id: target.id },
        data: { passwordHash },
      }),
      prisma.session.updateMany({
        where: { userId: target.id, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    ]);

    for (const s of activeSessions) invalidateSessionCache(s.id);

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
  },
};
