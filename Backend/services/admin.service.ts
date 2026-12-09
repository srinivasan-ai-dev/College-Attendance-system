import bcrypt from "bcryptjs";
import { Role } from "@prisma/client";
import {
  getTenantConfigCached,
  getTenantDb,
  invalidateSessionCache,
  invalidateTenantConfigCache,
} from "../../Database/client";
import { parseRegisterNumber } from "../shared/auParser";
import { ServiceError } from "../shared/httpServer";

export interface StudentImportInput {
  regNo: string;
  name: string;
  department: string;
  batchYear: number;
}

export type DbTableName =
  | "Student"
  | "GraduatedStudent"
  | "LateEntry"
  | "User"
  | "Department"
  | "Tenant"
  | "AuditLog";

export interface DbQueryParams {
  table: DbTableName;
  department?: string;
  batchYear?: string;
  dateKey?: string;
  role?: string;
  search?: string;
}

function assertTenantId(tenantId: string): string {
  if (!tenantId || !tenantId.trim()) {
    throw new ServiceError("Campus session required", 403);
  }
  return tenantId;
}

async function writeAudit(
  tenantId: string,
  actorUsername: string,
  action: string,
  targetType: string,
  targetId: string | undefined,
  summary: string,
  extra?: Record<string, unknown>
) {
  const db = getTenantDb(tenantId);
  await db.auditLog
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

  // Keep audit storage lean: retain 90 days of tamper-proof logs
  if (Math.random() < 0.05) {
    const cutoff90d = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
    db.auditLog
      .deleteMany({ where: { createdAt: { lt: cutoff90d } } })
      .catch(() => {});
  }
}

export const adminService = {
  async bulkImportStudents(
    tenantId: string,
    students: StudentImportInput[],
    actorUsername: string
  ) {
    assertTenantId(tenantId);
    const db = getTenantDb(tenantId);
    const config = await getTenantConfigCached(tenantId);
    if (!config) throw new ServiceError("College configuration not found", 404);

    const validMap = new Map<
      string,
      {
        tenantId: string;
        regNo: string;
        name: string;
        department: string;
        batchYear: number;
      }
    >();
    for (const s of students) {
      if (!/^\d{12}$/.test(s.regNo) || !s.name || !s.department) continue;
      const regNo = s.regNo.trim();
      const department = s.department.trim().toUpperCase();
      validMap.set(`${regNo}:${department}`, {
        tenantId,
        regNo,
        name: s.name.trim().toUpperCase(),
        department,
        batchYear: Number(s.batchYear),
      });
    }
    const valid = Array.from(validMap.values());

    if (valid.length === 0) {
      throw new ServiceError("No valid student rows provided", 400);
    }

    const [currentCount, existingMatches] = await Promise.all([
      db.student.count(),
      db.student.findMany({
        where: { regNo: { in: valid.map((v) => v.regNo) } },
        select: { regNo: true, department: true },
      }),
    ]);
    const existingSet = new Set(
      existingMatches.map((e) => `${e.regNo}:${e.department}`)
    );
    const newInsertsCount = valid.filter(
      (v) => !existingSet.has(`${v.regNo}:${v.department}`)
    ).length;

    if (currentCount + newInsertsCount > config.maxStudents) {
      throw new ServiceError(
        `Student directory capacity reached (${config.maxStudents} maximum).`,
        403
      );
    }

    let importedCount = 0;
    const CHUNK_SIZE = 500;
    for (let i = 0; i < valid.length; i += CHUNK_SIZE) {
      const chunk = valid.slice(i, i + CHUNK_SIZE);
      const result = await db.student.createMany({
        data: chunk,
        skipDuplicates: true,
      });
      importedCount += result.count;
    }

    const depts = Array.from(new Set(valid.map((s) => s.department))).join(", ");
    await writeAudit(
      tenantId,
      actorUsername,
      "BULK_IMPORT_STUDENTS",
      "Student",
      depts,
      `Imported ${importedCount} new student(s) out of ${valid.length} submitted (${depts})`,
      { importedCount, submittedCount: valid.length }
    );

    return { importedCount, submittedCount: valid.length };
  },

  async resolveUnregisteredStudent(
    tenantId: string,
    actorUsername: string,
    input: { regNo: string; name: string; department?: string }
  ) {
    assertTenantId(tenantId);
    const db = getTenantDb(tenantId);

    const regNo = input.regNo.trim();
    const name = input.name.trim().toUpperCase();
    if (!/^\d{12}$/.test(regNo) || !name) {
      throw new ServiceError(
        "Valid 12-digit Register No and Student Name are required",
        400
      );
    }

    const config = await getTenantConfigCached(tenantId);
    if (!config) throw new ServiceError("College configuration not found", 404);

    const parsed = parseRegisterNumber(regNo, config.deptMap);
    if (!parsed) {
      throw new ServiceError("Invalid 12-digit Register Number", 400);
    }

    const department =
      input.department?.trim().toUpperCase() || parsed.department;
    const batchYear = parsed.batchYear;

    const existing = await db.student.findUnique({
      where: {
        tenantId_regNo_department: { tenantId, regNo, department },
      },
    });

    if (!existing) {
      const currentCount = await db.student.count();
      if (currentCount >= config.maxStudents) {
        throw new ServiceError(
          `Student directory capacity reached (${config.maxStudents} maximum).`,
          403
        );
      }
    }

    const [student, updatedEntries] = await Promise.all([
      db.student.upsert({
        where: {
          tenantId_regNo_department: { tenantId, regNo, department },
        },
        update: { name, batchYear },
        create: { tenantId, regNo, name, department, batchYear },
        select: { regNo: true, name: true, department: true, batchYear: true },
      }),
      db.lateEntry.updateMany({
        where: { regNo, studentName: "UNREGISTERED" },
        data: { studentName: name, department },
      }),
    ]);

    await writeAudit(
      tenantId,
      actorUsername,
      "RESOLVE_UNREGISTERED",
      "Student",
      regNo,
      `Registered ${regNo} as '${name}' (${department}) and updated ${updatedEntries.count} late entry record(s)`,
      { name, department, updatedEntriesCount: updatedEntries.count }
    );

    return { student, updatedEntriesCount: updatedEntries.count };
  },

  async getBatchSummaries(tenantId: string) {
    assertTenantId(tenantId);
    const db = getTenantDb(tenantId);

    const [activeGroups, graduatedGroups] = await Promise.all([
      db.student.groupBy({
        by: ["batchYear"],
        _count: { regNo: true },
        orderBy: { batchYear: "asc" },
      }),
      db.graduatedStudent.groupBy({
        by: ["batchYear"],
        _count: { regNo: true },
        orderBy: { batchYear: "desc" },
      }),
    ]);

    return {
      activeBatches: activeGroups.map((g) => ({
        batchYear: g.batchYear,
        count: g._count.regNo,
      })),
      graduatedBatches: graduatedGroups.map((g) => ({
        batchYear: g.batchYear,
        count: g._count.regNo,
      })),
    };
  },

  async archiveGraduatedBatch(
    tenantId: string,
    actorUsername: string,
    batchYear: number
  ) {
    assertTenantId(tenantId);
    const db = getTenantDb(tenantId);
    if (!batchYear || batchYear < 2000 || batchYear > 2100) {
      throw new ServiceError("Valid batchYear is required", 400);
    }

    const students = await db.student.findMany({ where: { batchYear } });
    if (students.length === 0) {
      return { archivedCount: 0 };
    }

    await db.graduatedStudent.createMany({
      data: students.map((s) => ({
        tenantId,
        regNo: s.regNo,
        name: s.name,
        department: s.department,
        batchYear: s.batchYear,
      })),
      skipDuplicates: true,
    });
    await db.student.deleteMany({ where: { batchYear } });

    await writeAudit(
      tenantId,
      actorUsername,
      "ARCHIVE_PASSED_OUT_BATCH",
      "GraduatedStudent",
      String(batchYear),
      `Marked ${batchYear} batch as passed out — archived ${students.length} student(s) to GraduatedStudent`,
      { archivedCount: students.length }
    );

    return { archivedCount: students.length };
  },

  async restoreGraduatedBatch(
    tenantId: string,
    actorUsername: string,
    batchYear: number
  ) {
    assertTenantId(tenantId);
    const db = getTenantDb(tenantId);
    if (!batchYear || batchYear < 2000 || batchYear > 2100) {
      throw new ServiceError("Valid batchYear is required", 400);
    }

    const graduated = await db.graduatedStudent.findMany({
      where: { batchYear },
    });
    if (graduated.length === 0) {
      return { restoredCount: 0 };
    }

    await db.student.createMany({
      data: graduated.map((s) => ({
        tenantId,
        regNo: s.regNo,
        name: s.name,
        department: s.department,
        batchYear: s.batchYear,
      })),
      skipDuplicates: true,
    });
    await db.graduatedStudent.deleteMany({ where: { batchYear } });

    await writeAudit(
      tenantId,
      actorUsername,
      "RESTORE_GRADUATED_BATCH",
      "Student",
      String(batchYear),
      `Restored ${graduated.length} student(s) from ${batchYear} graduated archive back to active Student table`,
      { restoredCount: graduated.length }
    );

    return { restoredCount: graduated.length };
  },

  async listUsers(tenantId: string) {
    assertTenantId(tenantId);
    const db = getTenantDb(tenantId);
    return db.user.findMany({
      select: {
        id: true,
        username: true,
        role: true,
        department: true,
        createdAt: true,
      },
      orderBy: { createdAt: "asc" },
    });
  },

  async createUser(
    tenantId: string,
    actorUsername: string,
    input: {
      username: string;
      password: string;
      role: Role;
      department?: string | null;
    }
  ) {
    assertTenantId(tenantId);
    const db = getTenantDb(tenantId);
    const config = await getTenantConfigCached(tenantId);
    if (!config) throw new ServiceError("College configuration not found", 404);

    if (input.role === Role.CEO) {
      throw new ServiceError("Invalid role specified", 403);
    }

    const username = input.username.trim();
    if (!username || input.password.length < 6) {
      throw new ServiceError(
        "Username and password (min 6 chars) are required",
        400
      );
    }

    const currentUserCount = await db.user.count();
    if (currentUserCount >= config.maxUsers) {
      throw new ServiceError(
        `Account limit reached (${config.maxUsers} maximum).`,
        403
      );
    }

    const department =
      input.role === "STAFF" && input.department
        ? input.department.trim().toUpperCase()
        : null;

    if (input.role === "STAFF" && !department) {
      throw new ServiceError("Department is required for STAFF role", 400);
    }

    if (input.role === "DEAN") {
      const existingDeanCount = await db.user.count({
        where: { role: Role.DEAN },
      });
      if (existingDeanCount >= 1) {
        throw new ServiceError(
          "Only 1 Dean account is allowed. Delete or reset the existing Dean account first.",
          409
        );
      }
    }

    const existing = await db.user.findUnique({
      where: { tenantId_username: { tenantId, username } },
    });
    if (existing) {
      throw new ServiceError("Username already exists", 409);
    }

    const passwordHash = await bcrypt.hash(input.password, 10);
    const created = await db.user.create({
      data: {
        tenantId,
        username,
        passwordHash,
        role: input.role,
        department,
      },
      select: {
        id: true,
        username: true,
        role: true,
        department: true,
        createdAt: true,
      },
    });

    await writeAudit(
      tenantId,
      actorUsername,
      "CREATE_USER",
      "User",
      created.username,
      `Created ${created.role} account '${created.username}'${
        created.department ? ` (${created.department})` : ""
      }`,
      { role: created.role, department: created.department }
    );

    return created;
  },

  async resetUserPassword(
    tenantId: string,
    actorUsername: string,
    id: string,
    password: string
  ) {
    assertTenantId(tenantId);
    const db = getTenantDb(tenantId);
    if (!id || password.length < 6) {
      throw new ServiceError(
        "User id and password (min 6 chars) are required",
        400
      );
    }

    const targetExisting = await db.user.findFirst({ where: { id } });
    if (!targetExisting) throw new ServiceError("User not found", 404);

    const passwordHash = await bcrypt.hash(password, 10);
    const activeSessions = await db.session.findMany({
      where: { userId: id, revokedAt: null },
      select: { id: true },
    });

    const [target] = await Promise.all([
      db.user.update({
        where: { id },
        data: { passwordHash },
        select: { username: true },
      }),
      db.session.updateMany({
        where: { userId: id, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    ]);

    for (const s of activeSessions) invalidateSessionCache(s.id);

    await writeAudit(
      tenantId,
      actorUsername,
      "RESET_PASSWORD",
      "User",
      target.username,
      `Reset password for '${target.username}' and revoked ${activeSessions.length} active device session(s)`
    );
  },

  async deleteUser(
    tenantId: string,
    actorUsername: string,
    id: string,
    actingUserId: string
  ) {
    assertTenantId(tenantId);
    const db = getTenantDb(tenantId);
    if (!id) throw new ServiceError("User id is required", 400);
    if (id === actingUserId) {
      throw new ServiceError("Cannot delete your own active account", 400);
    }

    const targetExisting = await db.user.findFirst({ where: { id } });
    if (!targetExisting) throw new ServiceError("User not found", 404);

    const activeSessions = await db.session.findMany({
      where: { userId: id, revokedAt: null },
      select: { id: true },
    });
    for (const s of activeSessions) invalidateSessionCache(s.id);

    const deleted = await db.user.delete({
      where: { id },
      select: { username: true, role: true },
    });

    await writeAudit(
      tenantId,
      actorUsername,
      "DELETE_USER",
      "User",
      deleted.username,
      `Deleted ${deleted.role} account '${deleted.username}'`
    );
  },

  async listActiveSessions(tenantId: string, currentSessionId?: string) {
    assertTenantId(tenantId);
    const db = getTenantDb(tenantId);
    const now = new Date();

    const rows = await db.session.findMany({
      where: {
        revokedAt: null,
        expiresAt: { gt: now },
      },
      select: {
        id: true,
        userId: true,
        deviceName: true,
        ipAddress: true,
        lastSeenAt: true,
        createdAt: true,
        expiresAt: true,
        user: {
          select: {
            username: true,
            role: true,
            department: true,
          },
        },
      },
      orderBy: { lastSeenAt: "desc" },
    });

    return rows.map((s) => ({
      id: s.id,
      userId: s.userId,
      username: s.user.username,
      role: s.user.role,
      department: s.user.department,
      deviceName: s.deviceName,
      ipAddress: s.ipAddress || "Unknown",
      lastSeenAt: s.lastSeenAt.toISOString(),
      createdAt: s.createdAt.toISOString(),
      expiresAt: s.expiresAt.toISOString(),
      isCurrent: Boolean(currentSessionId && s.id === currentSessionId),
    }));
  },

  async revokeSession(
    tenantId: string,
    actorUsername: string,
    sessionId: string
  ) {
    assertTenantId(tenantId);
    const db = getTenantDb(tenantId);
    if (!sessionId) throw new ServiceError("Session id is required", 400);

    const target = await db.session.findFirst({
      where: { id: sessionId, revokedAt: null },
      select: {
        id: true,
        deviceName: true,
        ipAddress: true,
        user: { select: { username: true, role: true } },
      },
    });
    if (!target) throw new ServiceError("Active session not found", 404);

    await db.session.update({
      where: { id: sessionId },
      data: { revokedAt: new Date() },
    });
    invalidateSessionCache(sessionId);

    await writeAudit(
      tenantId,
      actorUsername,
      "REVOKE_DEVICE_SESSION",
      "Session",
      target.user.username,
      `Revoked device access for '${target.user.username}' (${target.user.role}) on ${target.deviceName} [${target.ipAddress || "Unknown IP"}]`
    );

    return { ok: true };
  },

  async revokeAllOtherSessions(
    tenantId: string,
    actorUsername: string,
    currentSessionId: string
  ) {
    assertTenantId(tenantId);
    const db = getTenantDb(tenantId);

    const others = await db.session.findMany({
      where: {
        revokedAt: null,
        expiresAt: { gt: new Date() },
        ...(currentSessionId ? { id: { not: currentSessionId } } : {}),
      },
      select: { id: true },
    });

    if (others.length === 0) return { revokedCount: 0 };

    await db.session.updateMany({
      where: {
        id: { in: others.map((o) => o.id) },
      },
      data: { revokedAt: new Date() },
    });

    for (const o of others) invalidateSessionCache(o.id);

    await writeAudit(
      tenantId,
      actorUsername,
      "REVOKE_OTHER_SESSIONS",
      "Session",
      undefined,
      `Revoked access across ${others.length} other signed-in device session(s)`
    );

    return { revokedCount: others.length };
  },

  async updateSettings(
    tenantId: string,
    actorUsername: string,
    input: {
      collegeName?: string;
      cutoffTime?: string;
      deptMapJson?: Record<string, string>;
    }
  ) {
    assertTenantId(tenantId);
    const db = getTenantDb(tenantId);
    const current = await getTenantConfigCached(tenantId);
    if (!current) throw new ServiceError("College configuration not found", 404);

    const collegeName =
      typeof input.collegeName === "string" && input.collegeName.trim()
        ? input.collegeName.trim()
        : current.collegeName;
    const cutoffTime =
      typeof input.cutoffTime === "string" &&
      /^\d{2}:\d{2}$/.test(input.cutoffTime)
        ? input.cutoffTime
        : current.cutoffTime;

    const updated = await db.tenant.update({
      where: { id: tenantId },
      data: {
        name: collegeName,
        cutoffTime,
        ...(input.deptMapJson ? { deptMapJson: input.deptMapJson } : {}),
      },
    });

    if (input.deptMapJson) {
      const entries = Object.entries(input.deptMapJson);
      for (const [code, name] of entries) {
        if (!code || !name) continue;
        await db.department.upsert({
          where: { tenantId_code: { tenantId, code } },
          update: { name: String(name).trim().toUpperCase(), isActive: true },
          create: {
            tenantId,
            code,
            name: String(name).trim().toUpperCase(),
            isActive: true,
          },
        });
      }
      const activeCodes = entries.map(([c]) => c);
      await db.department.updateMany({
        where: { code: { notIn: activeCodes } },
        data: { isActive: false },
      });
    }

    invalidateTenantConfigCache(tenantId);
    await writeAudit(
      tenantId,
      actorUsername,
      "UPDATE_SETTINGS",
      "CampusProfile",
      updated.slug,
      `Updated college config: cutoff=${cutoffTime}, name='${collegeName}', departments=${Object.keys(
        input.deptMapJson || {}
      ).join("/")}`
    );

    return {
      collegeName: updated.name,
      cutoffTime: updated.cutoffTime,
      deptMapJson: updated.deptMapJson,
    };
  },

  async purgeOldRecords(tenantId: string, actorUsername: string) {
    assertTenantId(tenantId);
    const db = getTenantDb(tenantId);
    const oneYearAgo = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000);
    const ninetyDaysAgo = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);

    const [entryResult] = await Promise.all([
      db.lateEntry.deleteMany({
        where: { timestamp: { lt: oneYearAgo } },
      }),
      db.auditLog.deleteMany({
        where: { createdAt: { lt: ninetyDaysAgo } },
      }),
      db.session.deleteMany({
        where: {
          OR: [
            { expiresAt: { lt: new Date() } },
            { revokedAt: { lt: ninetyDaysAgo } },
          ],
        },
      }),
    ]);

    await writeAudit(
      tenantId,
      actorUsername,
      "PURGE_OLD_RECORDS",
      "LateEntry",
      undefined,
      `Purged ${entryResult.count} late entry record(s) older than 365 days and expired session/audit logs`,
      { deletedCount: entryResult.count }
    );
    return { deletedCount: entryResult.count };
  },

  async listAuditLogs(tenantId: string, limit = 50) {
    assertTenantId(tenantId);
    const db = getTenantDb(tenantId);
    return db.auditLog.findMany({
      select: {
        id: true,
        actorUsername: true,
        action: true,
        targetType: true,
        targetId: true,
        details: true,
        createdAt: true,
      },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  },

  /**
   * Super Admin Database Explorer scoped to this campus. Never leaks tenantId or SaaS internals.
   * Small & audit tables load immediately; bulk tables require at least one filter.
   */
  async queryDatabase(tenantId: string, params: DbQueryParams) {
    assertTenantId(tenantId);
    const db = getTenantDb(tenantId);

    const dept = params.department?.trim().toUpperCase();
    const batch = params.batchYear ? parseInt(params.batchYear, 10) : NaN;
    const dateKey = params.dateKey?.trim();
    const role = params.role?.trim().toUpperCase();
    const search = params.search?.trim();

    const hasAnyFilter = Boolean(
      (dept && dept !== "ALL") ||
        (!Number.isNaN(batch) && batch > 1999) ||
        dateKey ||
        (role && role !== "ALL") ||
        search
    );

    const isBulkTable =
      params.table === "Student" ||
      params.table === "GraduatedStudent" ||
      params.table === "LateEntry";

    if (isBulkTable && !hasAnyFilter) {
      throw new ServiceError(
        "Apply at least one filter (Department, Batch Year, Date, or Search) before querying.",
        400
      );
    }

    switch (params.table) {
      case "Student": {
        const rows = await db.student.findMany({
          where: {
            ...(dept && dept !== "ALL" ? { department: dept } : {}),
            ...(!Number.isNaN(batch) ? { batchYear: batch } : {}),
            ...(search
              ? {
                  OR: [
                    { regNo: { contains: search, mode: "insensitive" } },
                    { name: { contains: search, mode: "insensitive" } },
                  ],
                }
              : {}),
          },
          select: {
            regNo: true,
            name: true,
            department: true,
            batchYear: true,
          },
          orderBy: [{ department: "asc" }, { regNo: "asc" }],
          take: 250,
        });
        return { rows };
      }
      case "GraduatedStudent": {
        const rows = await db.graduatedStudent.findMany({
          where: {
            ...(dept && dept !== "ALL" ? { department: dept } : {}),
            ...(!Number.isNaN(batch) ? { batchYear: batch } : {}),
            ...(search
              ? {
                  OR: [
                    { regNo: { contains: search, mode: "insensitive" } },
                    { name: { contains: search, mode: "insensitive" } },
                  ],
                }
              : {}),
          },
          select: {
            regNo: true,
            name: true,
            department: true,
            batchYear: true,
            graduatedAt: true,
          },
          orderBy: [{ batchYear: "desc" }, { regNo: "asc" }],
          take: 250,
        });
        return { rows };
      }
      case "LateEntry": {
        const rows = await db.lateEntry.findMany({
          where: {
            ...(dept && dept !== "ALL" ? { department: dept } : {}),
            ...(dateKey ? { dateKey } : {}),
            ...(search
              ? {
                  OR: [
                    { regNo: { contains: search, mode: "insensitive" } },
                    { studentName: { contains: search, mode: "insensitive" } },
                    { recordedBy: { contains: search, mode: "insensitive" } },
                  ],
                }
              : {}),
          },
          select: {
            id: true,
            regNo: true,
            studentName: true,
            department: true,
            yearOfStudy: true,
            dateKey: true,
            minutesLate: true,
            entryReason: true,
            recordedBy: true,
            timestamp: true,
          },
          orderBy: { timestamp: "desc" },
          take: 250,
        });
        return { rows };
      }
      case "User": {
        const rows = await db.user.findMany({
          where: {
            ...(dept && dept !== "ALL" ? { department: dept } : {}),
            ...(role && role !== "ALL" ? { role: role as Role } : {}),
            ...(search
              ? { username: { contains: search, mode: "insensitive" } }
              : {}),
          },
          select: {
            id: true,
            username: true,
            role: true,
            department: true,
            createdAt: true,
          },
          orderBy: { createdAt: "asc" },
          take: 200,
        });
        return { rows };
      }
      case "Department": {
        const rows = await db.department.findMany({
          where: {
            ...(dept && dept !== "ALL" ? { name: dept } : {}),
            ...(search
              ? {
                  OR: [
                    { code: { contains: search, mode: "insensitive" } },
                    { name: { contains: search, mode: "insensitive" } },
                  ],
                }
              : {}),
          },
          select: {
            code: true,
            name: true,
            isActive: true,
            createdAt: true,
          },
          orderBy: { code: "asc" },
        });
        return { rows };
      }
      case "Tenant": {
        const row = await db.tenant.findUnique({ where: { id: tenantId } });
        return {
          rows: row
            ? [
                {
                  campusCode: row.slug,
                  collegeName: row.name,
                  cutoffTime: row.cutoffTime,
                  deptMapJson: row.deptMapJson,
                  updatedAt: row.updatedAt,
                },
              ]
            : [],
        };
      }
      case "AuditLog": {
        const rows = await db.auditLog.findMany({
          where: {
            ...(search
              ? {
                  OR: [
                    { actorUsername: { contains: search, mode: "insensitive" } },
                    { action: { contains: search, mode: "insensitive" } },
                    { targetType: { contains: search, mode: "insensitive" } },
                  ],
                }
              : {}),
          },
          select: {
            id: true,
            actorUsername: true,
            action: true,
            targetType: true,
            targetId: true,
            details: true,
            createdAt: true,
          },
          orderBy: { createdAt: "desc" },
          take: 100,
        });
        return { rows };
      }
      default:
        throw new ServiceError("Unsupported table", 400);
    }
  },

  async updateDbRecord(
    tenantId: string,
    actorUsername: string,
    table: DbTableName,
    payload: Record<string, unknown>
  ) {
    assertTenantId(tenantId);
    const db = getTenantDb(tenantId);

    if (table === "Student") {
      const regNo = String(payload.regNo || "").trim();
      const department = String(payload.department || "").trim().toUpperCase();
      const name = String(payload.name || "").trim().toUpperCase();
      const batchYear = Number(payload.batchYear);
      if (!/^\d{12}$/.test(regNo) || !department || !name) {
        throw new ServiceError(
          "Valid regNo, department, and name required",
          400
        );
      }
      const updated = await db.student.update({
        where: {
          tenantId_regNo_department: { tenantId, regNo, department },
        },
        data: { name, ...(!Number.isNaN(batchYear) ? { batchYear } : {}) },
        select: { regNo: true, name: true, department: true, batchYear: true },
      });
      await writeAudit(
        tenantId,
        actorUsername,
        "DB_UPDATE_STUDENT",
        "Student",
        regNo,
        `Updated Student ${regNo} (${department}) → name='${name}'`
      );
      return updated;
    }

    if (table === "LateEntry") {
      const id = String(payload.id || "");
      const existing = await db.lateEntry.findFirst({ where: { id } });
      if (!existing) throw new ServiceError("Late entry not found", 404);

      const studentName = String(payload.studentName || "")
        .trim()
        .toUpperCase();
      const department = String(payload.department || "")
        .trim()
        .toUpperCase();
      const minutesLate = Number(payload.minutesLate);
      const updated = await db.lateEntry.update({
        where: { id },
        data: {
          ...(studentName ? { studentName } : {}),
          ...(department ? { department } : {}),
          ...(!Number.isNaN(minutesLate) ? { minutesLate } : {}),
        },
        select: {
          id: true,
          regNo: true,
          studentName: true,
          department: true,
          yearOfStudy: true,
          dateKey: true,
          minutesLate: true,
          entryReason: true,
          recordedBy: true,
          timestamp: true,
        },
      });
      await writeAudit(
        tenantId,
        actorUsername,
        "DB_UPDATE_LATE_ENTRY",
        "LateEntry",
        id,
        `Updated LateEntry ${updated.regNo} (${updated.dateKey}) → name='${updated.studentName}', late=${updated.minutesLate}m`
      );
      return updated;
    }

    if (table === "Department") {
      const code = String(payload.code || "").trim();
      const name = String(payload.name || "").trim().toUpperCase();
      const isActive = Boolean(payload.isActive);
      const updated = await db.department.update({
        where: { tenantId_code: { tenantId, code } },
        data: { name, isActive },
        select: { code: true, name: true, isActive: true, createdAt: true },
      });
      await writeAudit(
        tenantId,
        actorUsername,
        "DB_UPDATE_DEPARTMENT",
        "Department",
        code,
        `Updated Department ${code} → '${name}' (active=${isActive})`
      );
      return updated;
    }

    throw new ServiceError(`Direct edit not supported for ${table}`, 400);
  },

  async deleteDbRecord(
    tenantId: string,
    actorUsername: string,
    actingUserId: string,
    table: DbTableName,
    key: Record<string, string>
  ) {
    assertTenantId(tenantId);
    const db = getTenantDb(tenantId);

    if (table === "Student") {
      const regNo = key.regNo || "";
      const department = key.department || "";
      await db.student.delete({
        where: {
          tenantId_regNo_department: { tenantId, regNo, department },
        },
      });
      await writeAudit(
        tenantId,
        actorUsername,
        "DB_DELETE_STUDENT",
        "Student",
        regNo,
        `Deleted student ${regNo} (${department}) from Student table`
      );
      return { ok: true };
    }

    if (table === "GraduatedStudent") {
      const regNo = key.regNo || "";
      await db.graduatedStudent.delete({
        where: { tenantId_regNo: { tenantId, regNo } },
      });
      await writeAudit(
        tenantId,
        actorUsername,
        "DB_DELETE_GRADUATED",
        "GraduatedStudent",
        regNo,
        `Deleted graduated student ${regNo}`
      );
      return { ok: true };
    }

    if (table === "LateEntry") {
      const id = key.id || "";
      const existing = await db.lateEntry.findFirst({ where: { id } });
      if (!existing) throw new ServiceError("Late entry not found", 404);

      const del = await db.lateEntry.delete({ where: { id } });
      await writeAudit(
        tenantId,
        actorUsername,
        "DB_DELETE_LATE_ENTRY",
        "LateEntry",
        id,
        `Deleted LateEntry for ${del.regNo} (${del.studentName}) on ${del.dateKey}`
      );
      return { ok: true };
    }

    if (table === "User") {
      await adminService.deleteUser(
        tenantId,
        actorUsername,
        key.id || "",
        actingUserId
      );
      return { ok: true };
    }

    if (table === "Department") {
      const code = key.code || "";
      await db.department.delete({
        where: { tenantId_code: { tenantId, code } },
      });
      await writeAudit(
        tenantId,
        actorUsername,
        "DB_DELETE_DEPARTMENT",
        "Department",
        code,
        `Deleted Department ${code}`
      );
      return { ok: true };
    }

    throw new ServiceError(`Direct delete not supported for ${table}`, 400);
  },
};
