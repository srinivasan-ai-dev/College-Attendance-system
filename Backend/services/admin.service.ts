import bcrypt from "bcryptjs";
import { Prisma, Role } from "@prisma/client";
import {
  getTenantConfigCached,
  getTenantDb,
  invalidateSessionCache,
  invalidateTenantConfigCache,
} from "../../Database/client";
import {
  getISTParts,
  isValidCutoffTime,
  parseRegisterNumber,
  sanitizeCsvUnsafeText,
} from "../shared/auParser";
import { ServiceError } from "../shared/httpServer";
import { mapPrismaError } from "../shared/prismaErrors";
import { assertValidPasswordInput } from "./auth.service";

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

const TENANT_ROLES = new Set<Role>([
  Role.SECURITY,
  Role.STAFF,
  Role.DEAN,
  Role.SUPER_ADMIN,
]);

function assertTenantId(tenantId: string): string {
  if (!tenantId || !tenantId.trim()) {
    throw new ServiceError("Campus session required", 403);
  }
  return tenantId;
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  if (!val || typeof val !== "object" || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function validateDeptMapInput(raw: unknown): Record<string, string> {
  if (!isPlainRecord(raw)) {
    throw new ServiceError("Department mapping must be a valid JSON object", 400);
  }
  const entries = Object.entries(raw);
  if (entries.length === 0) {
    throw new ServiceError("At least one department mapping is required", 400);
  }

  const normalized: Record<string, string> = {};
  const seenNames = new Set<string>();

  for (const [rawCode, rawName] of entries) {
    if (
      rawCode === "__proto__" ||
      rawCode === "constructor" ||
      rawCode === "prototype"
    ) {
      throw new ServiceError("Invalid department code key", 400);
    }
    const code = rawCode.trim();
    if (!/^\d{3}$/.test(code)) {
      throw new ServiceError(
        `Department code '${code}' must be exactly 3 digits`,
        400
      );
    }
    if (typeof rawName !== "string") {
      throw new ServiceError(
        `Department name for code '${code}' must be a string`,
        400
      );
    }
    const cleanName = sanitizeCsvUnsafeText(rawName).toUpperCase();
    if (!cleanName || cleanName.length > 24) {
      throw new ServiceError(
        `Department name for code '${code}' must be 1–24 safe characters`,
        400
      );
    }
    if (seenNames.has(cleanName)) {
      throw new ServiceError(
        `Duplicate department name '${cleanName}' across codes`,
        400
      );
    }
    seenNames.add(cleanName);
    normalized[code] = cleanName;
  }

  return normalized;
}

function parseStrictBoolean(val: unknown): boolean {
  if (typeof val === "boolean") return val;
  if (val === "true") return true;
  if (val === "false") return false;
  throw new ServiceError("Invalid boolean value for isActive", 400);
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
  try {
    await db.auditLog.create({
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
    console.error(`[audit:${tenantId}] Failed to record ${action}:`, err);
  }
}

export const adminService = {
  async bulkImportStudents(
    tenantId: string,
    students: StudentImportInput[],
    actorUsername: string
  ) {
    assertTenantId(tenantId);
    if (!Array.isArray(students)) {
      throw new ServiceError("students must be an array", 400);
    }
    if (students.length === 0) {
      throw new ServiceError("No valid student rows provided", 400);
    }
    if (students.length > 2000) {
      throw new ServiceError(
        "Batch exceeds 2,000 rows limit per request. Split into smaller batches.",
        400
      );
    }

    const db = getTenantDb(tenantId);
    const config = await getTenantConfigCached(tenantId, { bypassCache: true });
    if (!config) throw new ServiceError("College configuration not found", 404);

    const maxBatchYear = getISTParts().year + 1;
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
      if (!s || typeof s !== "object") continue;
      const regNo = typeof s.regNo === "string" ? s.regNo.trim() : "";
      const rawName = typeof s.name === "string" ? s.name : "";
      const rawDept = typeof s.department === "string" ? s.department : "";
      const name = sanitizeCsvUnsafeText(rawName).toUpperCase();
      const department = sanitizeCsvUnsafeText(rawDept).toUpperCase();
      const batchYear = Number(s.batchYear);

      if (
        !/^\d{12}$/.test(regNo) ||
        !name ||
        !department ||
        !Number.isInteger(batchYear) ||
        batchYear < 2000 ||
        batchYear > maxBatchYear
      ) {
        continue;
      }
      validMap.set(`${regNo}:${department}`, {
        tenantId,
        regNo,
        name,
        department,
        batchYear,
      });
    }

    const valid = Array.from(validMap.values());
    if (valid.length === 0) {
      throw new ServiceError("No valid student rows provided", 400);
    }

    const importedCount = await db.$transaction(
      async (tx) => {
        await tx.tenant.update({
          where: { id: tenantId },
          data: { name: config.collegeName },
        });
        const currentCount = await tx.student.count();
        const existingSet = new Set<string>();
        const CHUNK_SIZE = 500;

        for (let i = 0; i < valid.length; i += CHUNK_SIZE) {
          const slice = valid.slice(i, i + CHUNK_SIZE);
          const matches = await tx.student.findMany({
            where: { regNo: { in: slice.map((v) => v.regNo) } },
            select: { regNo: true, department: true },
          });
          for (const m of matches) {
            existingSet.add(`${m.regNo}:${m.department}`);
          }
        }

        const newInsertsCount = valid.filter(
          (v) => !existingSet.has(`${v.regNo}:${v.department}`)
        ).length;

        if (currentCount + newInsertsCount > config.maxStudents) {
          throw new ServiceError(
            `Student directory capacity reached (${config.maxStudents} maximum).`,
            403
          );
        }

        let count = 0;
        for (let i = 0; i < valid.length; i += CHUNK_SIZE) {
          const chunk = valid.slice(i, i + CHUNK_SIZE);
          const res = await tx.student.createMany({
            data: chunk,
            skipDuplicates: true,
          });
          count += res.count;
        }

        // Resolve any earlier UNREGISTERED LateEntry logs matching newly imported students
        const validByReg = new Map<string, (typeof valid)[number]>();
        for (const v of valid) {
          if (!validByReg.has(v.regNo)) validByReg.set(v.regNo, v);
        }
        const unresolvedMatches = await tx.lateEntry.findMany({
          where: {
            regNo: { in: Array.from(validByReg.keys()) },
            studentName: "UNREGISTERED",
          },
          select: { regNo: true },
          distinct: ["regNo"],
        });
        for (const u of unresolvedMatches) {
          const st = validByReg.get(u.regNo);
          if (st) {
            await tx.lateEntry.updateMany({
              where: { regNo: st.regNo, studentName: "UNREGISTERED" },
              data: { studentName: st.name, department: st.department },
            });
          }
        }

        const depts = Array.from(new Set(valid.map((s) => s.department))).join(
          ", "
        );
        await tx.auditLog.create({
          data: {
            tenantId,
            actorUsername,
            action: "BULK_IMPORT_STUDENTS",
            targetType: "Student",
            targetId: depts,
            details: {
              summary: `Imported ${count} new student(s) out of ${valid.length} submitted (${depts})`,
              importedCount: count,
              submittedCount: valid.length,
              skippedCount: Math.max(0, valid.length - count),
            },
          },
        });

        return count;
      },
      { timeout: 20000 }
    );

    return {
      importedCount,
      submittedCount: valid.length,
      skippedCount: Math.max(0, valid.length - importedCount),
    };
  },

  async resolveUnregisteredStudent(
    tenantId: string,
    actorUsername: string,
    input: { regNo: string; name: string; department?: string }
  ) {
    assertTenantId(tenantId);
    const db = getTenantDb(tenantId);

    const regNo = (input.regNo || "").trim();
    const name = sanitizeCsvUnsafeText(input.name || "").toUpperCase();
    if (!/^\d{12}$/.test(regNo) || !name) {
      throw new ServiceError(
        "Valid 12-digit Register No and safe Student Name are required",
        400
      );
    }

    const config = await getTenantConfigCached(tenantId, { bypassCache: true });
    if (!config) throw new ServiceError("College configuration not found", 404);

    const parsed = parseRegisterNumber(regNo, config.deptMap);
    if (!parsed) {
      throw new ServiceError("Invalid 12-digit Register Number", 400);
    }

    const incomingDept = input.department
      ? sanitizeCsvUnsafeText(input.department).toUpperCase()
      : "";
    const department =
      !incomingDept || incomingDept.startsWith("DEPT-")
        ? parsed.department
        : incomingDept;
    const batchYear = parsed.batchYear;

    const result = await db.$transaction(async (tx) => {
      await tx.tenant.update({
        where: { id: tenantId },
        data: { name: config.collegeName },
      });
      const existing = await tx.student.findUnique({
        where: {
          tenantId_regNo_department: { tenantId, regNo, department },
        },
      });

      if (!existing) {
        const currentCount = await tx.student.count();
        if (currentCount >= config.maxStudents) {
          throw new ServiceError(
            `Student directory capacity reached (${config.maxStudents} maximum).`,
            403
          );
        }
      }

      const student = await tx.student.upsert({
        where: {
          tenantId_regNo_department: { tenantId, regNo, department },
        },
        update: { name, batchYear },
        create: { tenantId, regNo, name, department, batchYear },
        select: { regNo: true, name: true, department: true, batchYear: true },
      });

      const updatedEntries = await tx.lateEntry.updateMany({
        where: { regNo, studentName: "UNREGISTERED" },
        data: { studentName: name, department },
      });

      await tx.auditLog.create({
        data: {
          tenantId,
          actorUsername,
          action: "RESOLVE_UNREGISTERED",
          targetType: "Student",
          targetId: regNo,
          details: {
            summary: `Registered ${regNo} as '${name}' (${department}) and updated ${updatedEntries.count} late entry record(s)`,
            name,
            department,
            updatedEntriesCount: updatedEntries.count,
          },
        },
      });

      return { student, updatedEntriesCount: updatedEntries.count };
    });

    return result;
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

    const activeStudentCount = activeGroups.reduce(
      (sum, g) => sum + g._count.regNo,
      0
    );

    return {
      activeStudentCount,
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
    if (!Number.isInteger(batchYear) || batchYear < 2000 || batchYear > 2100) {
      throw new ServiceError("Valid batchYear is required", 400);
    }

    const archivedCount = await db.$transaction(
      async (tx) => {
        const students = await tx.student.findMany({ where: { batchYear } });
        if (students.length === 0) return 0;

        const CHUNK = 500;
        for (let i = 0; i < students.length; i += CHUNK) {
          const chunk = students.slice(i, i + CHUNK);
          await tx.graduatedStudent.createMany({
            data: chunk.map((s) => ({
              tenantId,
              regNo: s.regNo,
              name: s.name,
              department: s.department,
              batchYear: s.batchYear,
            })),
            skipDuplicates: true,
          });
        }

        // Delete ONLY exact archived tuples grouped by department so concurrent inserts aren't deleted
        const byDept = new Map<string, string[]>();
        for (const s of students) {
          const list = byDept.get(s.department) || [];
          list.push(s.regNo);
          byDept.set(s.department, list);
        }
        for (const [dept, regNos] of byDept.entries()) {
          for (let i = 0; i < regNos.length; i += CHUNK) {
            await tx.student.deleteMany({
              where: {
                batchYear,
                department: dept,
                regNo: { in: regNos.slice(i, i + CHUNK) },
              },
            });
          }
        }

        await tx.auditLog.create({
          data: {
            tenantId,
            actorUsername,
            action: "ARCHIVE_PASSED_OUT_BATCH",
            targetType: "GraduatedStudent",
            targetId: String(batchYear),
            details: {
              summary: `Marked ${batchYear} batch as passed out — archived ${students.length} student(s) to GraduatedStudent`,
              archivedCount: students.length,
            },
          },
        });

        return students.length;
      },
      { timeout: 25000 }
    );

    return { archivedCount };
  },

  async restoreGraduatedBatch(
    tenantId: string,
    actorUsername: string,
    batchYear: number
  ) {
    assertTenantId(tenantId);
    const db = getTenantDb(tenantId);
    if (!Number.isInteger(batchYear) || batchYear < 2000 || batchYear > 2100) {
      throw new ServiceError("Valid batchYear is required", 400);
    }

    const config = await getTenantConfigCached(tenantId, { bypassCache: true });
    if (!config) throw new ServiceError("College configuration not found", 404);

    const restoredCount = await db.$transaction(
      async (tx) => {
        await tx.tenant.update({
          where: { id: tenantId },
          data: { name: config.collegeName },
        });
        const graduated = await tx.graduatedStudent.findMany({
          where: { batchYear },
        });
        if (graduated.length === 0) return 0;

        const currentActive = await tx.student.count();
        if (currentActive + graduated.length > config.maxStudents) {
          throw new ServiceError(
            `Cannot restore ${graduated.length} students — exceeds ${config.maxStudents} active capacity.`,
            403
          );
        }

        const CHUNK = 500;
        let createdCount = 0;
        for (let i = 0; i < graduated.length; i += CHUNK) {
          const chunk = graduated.slice(i, i + CHUNK);
          const created = await tx.student.createMany({
            data: chunk.map((s) => ({
              tenantId,
              regNo: s.regNo,
              name: s.name,
              department: s.department,
              batchYear: s.batchYear,
            })),
            skipDuplicates: true,
          });
          createdCount += created.count;
        }

        const byDept = new Map<string, string[]>();
        for (const s of graduated) {
          const list = byDept.get(s.department) || [];
          list.push(s.regNo);
          byDept.set(s.department, list);
        }
        for (const [dept, regNos] of byDept.entries()) {
          for (let i = 0; i < regNos.length; i += CHUNK) {
            await tx.graduatedStudent.deleteMany({
              where: {
                batchYear,
                department: dept,
                regNo: { in: regNos.slice(i, i + CHUNK) },
              },
            });
          }
        }

        await tx.auditLog.create({
          data: {
            tenantId,
            actorUsername,
            action: "RESTORE_GRADUATED_BATCH",
            targetType: "Student",
            targetId: String(batchYear),
            details: {
              summary: `Restored ${createdCount} student(s) from ${batchYear} graduated archive back to active Student table`,
              restoredCount: createdCount,
            },
          },
        });

        return createdCount;
      },
      { timeout: 25000 }
    );

    return { restoredCount };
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
    const config = await getTenantConfigCached(tenantId, { bypassCache: true });
    if (!config) throw new ServiceError("College configuration not found", 404);

    if (input.role === Role.CEO || !TENANT_ROLES.has(input.role)) {
      throw new ServiceError("Invalid role specified", 400);
    }

    const username = sanitizeCsvUnsafeText(input.username || "");
    if (!username || username.length < 2 || username.length > 64) {
      throw new ServiceError(
        "Username must be 2–64 safe characters",
        400
      );
    }
    assertValidPasswordInput(
      input.password,
      input.role === Role.SUPER_ADMIN ? 8 : 6
    );

    const department =
      input.role === "STAFF" && input.department
        ? sanitizeCsvUnsafeText(input.department).toUpperCase()
        : null;

    if (input.role === "STAFF" && !department) {
      throw new ServiceError("Department is required for STAFF role", 400);
    }

    const passwordHash = await bcrypt.hash(input.password, 10);

    try {
      const created = await db.$transaction(async (tx) => {
        await tx.tenant.update({
          where: { id: tenantId },
          data: { name: config.collegeName },
        });
        const currentUserCount = await tx.user.count();
        if (currentUserCount >= config.maxUsers) {
          throw new ServiceError(
            `Account limit reached (${config.maxUsers} maximum).`,
            403
          );
        }

        if (input.role === "DEAN") {
          const existingDeanCount = await tx.user.count({
            where: { role: Role.DEAN },
          });
          if (existingDeanCount >= 1) {
            throw new ServiceError(
              "Only 1 Dean account is allowed. Delete or reset the existing Dean account first.",
              409
            );
          }
        }

        const existing = await tx.user.findUnique({
          where: { tenantId_username: { tenantId, username } },
        });
        if (existing) {
          throw new ServiceError("Username already exists", 409);
        }

        const userRow = await tx.user.create({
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

        await tx.auditLog.create({
          data: {
            tenantId,
            actorUsername,
            action: "CREATE_USER",
            targetType: "User",
            targetId: userRow.username,
            details: {
              summary: `Created ${userRow.role} account '${userRow.username}'${
                userRow.department ? ` (${userRow.department})` : ""
              }`,
              role: userRow.role,
              department: userRow.department,
            },
          },
        });

        return userRow;
      });

      return created;
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === "P2002"
      ) {
        throw new ServiceError(
          input.role === Role.DEAN
            ? "Only 1 Dean account is allowed or username already exists"
            : "Username already exists",
          409
        );
      }
      mapPrismaError(err, { conflict: "Username already exists" });
    }
  },

  async resetUserPassword(
    tenantId: string,
    actorUsername: string,
    id: string,
    password: string
  ) {
    assertTenantId(tenantId);
    const db = getTenantDb(tenantId);
    if (!id) throw new ServiceError("User id is required", 400);

    const targetMeta = await db.user.findFirst({
      where: { id },
      select: { role: true },
    });
    if (!targetMeta) throw new ServiceError("User not found", 404);
    assertValidPasswordInput(
      password,
      targetMeta.role === Role.SUPER_ADMIN ? 8 : 6
    );

    const passwordHash = await bcrypt.hash(password, 10);

    try {
      const revokedIds = await db.$transaction(async (tx) => {
        const targetExisting = await tx.user.findFirst({ where: { id } });
        if (!targetExisting) throw new ServiceError("User not found", 404);

        const activeSessions = await tx.session.findMany({
          where: { userId: id, revokedAt: null },
          select: { id: true },
        });

        await tx.user.update({
          where: { id },
          data: { passwordHash },
        });

        if (activeSessions.length > 0) {
          await tx.session.updateMany({
            where: { userId: id, revokedAt: null },
            data: { revokedAt: new Date() },
          });
        }

        await tx.auditLog.create({
          data: {
            tenantId,
            actorUsername,
            action: "RESET_PASSWORD",
            targetType: "User",
            targetId: targetExisting.username,
            details: {
              summary: `Reset password for '${targetExisting.username}' and revoked ${activeSessions.length} active device session(s)`,
            },
          },
        });

        return activeSessions.map((s) => s.id);
      });

      await Promise.all(revokedIds.map((sid) => invalidateSessionCache(sid)));
    } catch (err) {
      mapPrismaError(err, { notFound: "User not found" });
    }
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

    try {
      const config = await getTenantConfigCached(tenantId, { bypassCache: true });
      const revokedIds = await db.$transaction(async (tx) => {
        if (config) {
          await tx.tenant.update({
            where: { id: tenantId },
            data: { name: config.collegeName },
          });
        }
        const targetExisting = await tx.user.findFirst({ where: { id } });
        if (!targetExisting) throw new ServiceError("User not found", 404);

        if (targetExisting.role === Role.SUPER_ADMIN) {
          const superAdminCount = await tx.user.count({
            where: { role: Role.SUPER_ADMIN },
          });
          if (superAdminCount <= 1) {
            throw new ServiceError(
              "Cannot delete the last Super Admin account",
              400
            );
          }
        }

        const activeSessions = await tx.session.findMany({
          where: { userId: id, revokedAt: null },
          select: { id: true },
        });

        const deleted = await tx.user.delete({
          where: { id },
          select: { username: true, role: true },
        });

        await tx.auditLog.create({
          data: {
            tenantId,
            actorUsername,
            action: "DELETE_USER",
            targetType: "User",
            targetId: deleted.username,
            details: {
              summary: `Deleted ${deleted.role} account '${deleted.username}'`,
            },
          },
        });

        return activeSessions.map((s) => s.id);
      });

      await Promise.all(revokedIds.map((sid) => invalidateSessionCache(sid)));
    } catch (err) {
      mapPrismaError(err, { notFound: "User not found" });
    }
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

    try {
      await db.$transaction(async (tx) => {
        const target = await tx.session.findFirst({
          where: { id: sessionId, revokedAt: null, expiresAt: { gt: new Date() } },
          select: {
            id: true,
            deviceName: true,
            ipAddress: true,
            user: { select: { username: true, role: true } },
          },
        });
        if (!target) throw new ServiceError("Active session not found", 404);

        await tx.session.update({
          where: { id: sessionId },
          data: { revokedAt: new Date() },
        });

        await tx.auditLog.create({
          data: {
            tenantId,
            actorUsername,
            action: "REVOKE_DEVICE_SESSION",
            targetType: "Session",
            targetId: target.user.username,
            details: {
              summary: `Revoked device access for '${target.user.username}' (${target.user.role}) on ${target.deviceName} [${target.ipAddress || "Unknown IP"}]`,
            },
          },
        });
      });

      await invalidateSessionCache(sessionId);
      return { ok: true };
    } catch (err) {
      mapPrismaError(err, { notFound: "Active session not found" });
    }
  },

  async revokeAllOtherSessions(
    tenantId: string,
    actorUsername: string,
    currentSessionId: string
  ) {
    assertTenantId(tenantId);
    const db = getTenantDb(tenantId);

    const revokedIds = await db.$transaction(async (tx) => {
      const others = await tx.session.findMany({
        where: {
          revokedAt: null,
          expiresAt: { gt: new Date() },
          ...(currentSessionId ? { id: { not: currentSessionId } } : {}),
        },
        select: { id: true },
      });

      if (others.length === 0) return [];

      await tx.session.updateMany({
        where: {
          id: { in: others.map((o) => o.id) },
        },
        data: { revokedAt: new Date() },
      });

      await tx.auditLog.create({
        data: {
          tenantId,
          actorUsername,
          action: "REVOKE_OTHER_SESSIONS",
          targetType: "Session",
          targetId: null,
          details: {
            summary: `Revoked access across ${others.length} other signed-in device session(s)`,
          },
        },
      });

      return others.map((o) => o.id);
    });

    await Promise.all(revokedIds.map((sid) => invalidateSessionCache(sid)));
    return { revokedCount: revokedIds.length };
  },

  async updateSettings(
    tenantId: string,
    actorUsername: string,
    input: {
      collegeName?: string;
      cutoffTime?: string;
      deptMapJson?: unknown;
    }
  ) {
    assertTenantId(tenantId);
    const db = getTenantDb(tenantId);
    const current = await getTenantConfigCached(tenantId, { bypassCache: true });
    if (!current) throw new ServiceError("College configuration not found", 404);

    let collegeName = current.collegeName;
    if (input.collegeName !== undefined) {
      const cleaned = sanitizeCsvUnsafeText(String(input.collegeName));
      if (!cleaned || cleaned.length > 120) {
        throw new ServiceError(
          "College Name must be 1–120 safe characters",
          400
        );
      }
      collegeName = cleaned;
    }

    let cutoffTime = current.cutoffTime;
    if (input.cutoffTime !== undefined) {
      if (typeof input.cutoffTime !== "string" || !isValidCutoffTime(input.cutoffTime)) {
        throw new ServiceError(
          "cutoffTime must be HH:MM (00:00–23:59)",
          400
        );
      }
      cutoffTime = input.cutoffTime;
    }

    const validatedDeptMap =
      input.deptMapJson !== undefined
        ? validateDeptMapInput(input.deptMapJson)
        : undefined;

    try {
      const updated = await db.$transaction(async (tx) => {
        const tenantRow = await tx.tenant.update({
          where: { id: tenantId },
          data: {
            name: collegeName,
            cutoffTime,
            ...(validatedDeptMap ? { deptMapJson: validatedDeptMap } : {}),
          },
        });

        if (validatedDeptMap) {
          const activeCodes = Object.keys(validatedDeptMap);
          await tx.department.deleteMany({
            where: { code: { notIn: activeCodes } },
          });
          // Assign temporary unique names first so swapped code->name mappings never hit P2002
          const existingRows = await tx.department.findMany({
            where: { code: { in: activeCodes } },
            select: { code: true },
          });
          for (const row of existingRows) {
            await tx.department.update({
              where: { tenantId_code: { tenantId, code: row.code } },
              data: { name: `__swap_${row.code}`, isActive: true },
            });
          }
          for (const [code, name] of Object.entries(validatedDeptMap)) {
            await tx.department.upsert({
              where: { tenantId_code: { tenantId, code } },
              update: { name, isActive: true },
              create: { tenantId, code, name, isActive: true },
            });
          }
        }

        await tx.auditLog.create({
          data: {
            tenantId,
            actorUsername,
            action: "UPDATE_SETTINGS",
            targetType: "CampusProfile",
            targetId: tenantRow.slug,
            details: {
              summary: `Updated college config: cutoff=${cutoffTime}, name='${collegeName}'`,
            },
          },
        });

        return tenantRow;
      });

      await invalidateTenantConfigCache(tenantId);

      return {
        collegeName: updated.name,
        cutoffTime: updated.cutoffTime,
        deptMapJson: updated.deptMapJson,
      };
    } catch (err) {
      mapPrismaError(err, { conflict: "Duplicate department code or name" });
    }
  },

  async purgeOldRecords(tenantId: string, actorUsername: string) {
    assertTenantId(tenantId);
    const db = getTenantDb(tenantId);
    const oneYearAgo = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000);
    const ninetyDaysAgo = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);

    const entryResult = await db.$transaction(async (tx) => {
      const deletedEntries = await tx.lateEntry.deleteMany({
        where: { timestamp: { lt: oneYearAgo } },
      });
      await tx.session.deleteMany({
        where: {
          OR: [
            { expiresAt: { lt: new Date() } },
            { revokedAt: { lt: ninetyDaysAgo } },
          ],
        },
      });
      return deletedEntries;
    });

    await writeAudit(
      tenantId,
      actorUsername,
      "PURGE_OLD_RECORDS",
      "LateEntry",
      undefined,
      `Purged ${entryResult.count} late entry record(s) older than 365 days and expired sessions`,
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

  async queryDatabase(tenantId: string, params: DbQueryParams) {
    assertTenantId(tenantId);
    const db = getTenantDb(tenantId);

    const dept = params.department?.trim().toUpperCase();
    const rawBatch = params.batchYear?.trim() || "";
    if (rawBatch && !/^\d{4}$/.test(rawBatch)) {
      throw new ServiceError("Batch year must be a 4-digit year", 400);
    }
    const batch = rawBatch ? parseInt(rawBatch, 10) : NaN;
    const dateKey = params.dateKey?.trim();
    const role = params.role?.trim().toUpperCase();
    const search = params.search?.trim();

    const hasDeptOrBatchOrSearch = Boolean(
      (dept && dept !== "ALL") ||
        (!Number.isNaN(batch) && batch > 1999) ||
        search
    );
    const hasLateFilter = Boolean(
      (dept && dept !== "ALL") || dateKey || search
    );

    if (
      (params.table === "Student" || params.table === "GraduatedStudent") &&
      !hasDeptOrBatchOrSearch
    ) {
      throw new ServiceError(
        "Apply at least one filter (Department, Batch Year, or Search) before querying.",
        400
      );
    }
    if (params.table === "LateEntry" && !hasLateFilter) {
      throw new ServiceError(
        "Apply at least one filter (Department, Date, or Search) before querying.",
        400
      );
    }

    const takeLimit = 250;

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
          take: takeLimit + 1,
        });
        return {
          rows: rows.slice(0, takeLimit),
          hasMore: rows.length > takeLimit,
        };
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
          take: takeLimit + 1,
        });
        return {
          rows: rows.slice(0, takeLimit),
          hasMore: rows.length > takeLimit,
        };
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
          take: takeLimit + 1,
        });
        return {
          rows: rows.slice(0, takeLimit),
          hasMore: rows.length > takeLimit,
        };
      }
      case "User": {
        const validRoleFilter =
          role && role !== "ALL" && TENANT_ROLES.has(role as Role)
            ? (role as Role)
            : undefined;
        const rows = await db.user.findMany({
          where: {
            ...(dept && dept !== "ALL" ? { department: dept } : {}),
            ...(validRoleFilter ? { role: validRoleFilter } : {}),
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
          take: 201,
        });
        return { rows: rows.slice(0, 200), hasMore: rows.length > 200 };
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
        return { rows, hasMore: false };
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
          hasMore: false,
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
          take: 101,
        });
        return { rows: rows.slice(0, 100), hasMore: rows.length > 100 };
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
    const maxBatchYear = getISTParts().year + 1;

    try {
      if (table === "Student") {
        const regNo = String(payload.regNo || "").trim();
        const department = String(payload.department || "").trim().toUpperCase();
        const name = sanitizeCsvUnsafeText(String(payload.name || "")).toUpperCase();

        if (!/^\d{12}$/.test(regNo) || !department || !name) {
          throw new ServiceError(
            "Valid regNo, department, and non-empty Student Name are required",
            400
          );
        }

        let batchYearUpdate: number | undefined;
        if (
          payload.batchYear !== undefined &&
          String(payload.batchYear).trim() !== ""
        ) {
          const parsedBatch = Number(payload.batchYear);
          if (
            !Number.isInteger(parsedBatch) ||
            parsedBatch < 2000 ||
            parsedBatch > maxBatchYear
          ) {
            throw new ServiceError(
              `Batch Year must be an integer between 2000 and ${maxBatchYear}`,
              400
            );
          }
          batchYearUpdate = parsedBatch;
        }

        const updated = await db.$transaction(async (tx) => {
          const row = await tx.student.update({
            where: {
              tenantId_regNo_department: { tenantId, regNo, department },
            },
            data: {
              name,
              ...(batchYearUpdate !== undefined
                ? { batchYear: batchYearUpdate }
                : {}),
            },
            select: {
              regNo: true,
              name: true,
              department: true,
              batchYear: true,
            },
          });
          await tx.auditLog.create({
            data: {
              tenantId,
              actorUsername,
              action: "DB_UPDATE_STUDENT",
              targetType: "Student",
              targetId: regNo,
              details: {
                summary: `Updated Student ${regNo} (${department}) → name='${name}'`,
              },
            },
          });
          return row;
        });
        return updated;
      }

      if (table === "LateEntry") {
        const id = String(payload.id || "").trim();
        if (!id) throw new ServiceError("Entry id is required", 400);

        const studentName = sanitizeCsvUnsafeText(
          String(payload.studentName || "")
        ).toUpperCase();
        const department = sanitizeCsvUnsafeText(
          String(payload.department || "")
        ).toUpperCase();
        const minutesRaw = String(payload.minutesLate ?? "").trim();

        if (!studentName || !department || !minutesRaw) {
          throw new ServiceError(
            "Student Name, Department, and Minutes Late are required",
            400
          );
        }
        const minutesLate = Number(minutesRaw);
        if (
          !Number.isInteger(minutesLate) ||
          minutesLate < 0 ||
          minutesLate > 1440
        ) {
          throw new ServiceError(
            "Minutes Late must be an integer between 0 and 1440",
            400
          );
        }

        const updated = await db.$transaction(async (tx) => {
          const existing = await tx.lateEntry.findFirst({ where: { id } });
          if (!existing) throw new ServiceError("Late entry not found", 404);

          const row = await tx.lateEntry.update({
            where: { id },
            data: { studentName, department, minutesLate },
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
          await tx.auditLog.create({
            data: {
              tenantId,
              actorUsername,
              action: "DB_UPDATE_LATE_ENTRY",
              targetType: "LateEntry",
              targetId: id,
              details: {
                summary: `Updated LateEntry ${row.regNo} (${row.dateKey}) → name='${row.studentName}', late=${row.minutesLate}m`,
              },
            },
          });
          return row;
        });
        return updated;
      }

      if (table === "Department") {
        const code = String(payload.code || "").trim();
        const name = sanitizeCsvUnsafeText(
          String(payload.name || "")
        ).toUpperCase();
        if (!/^\d{3}$/.test(code) || !name || name.length > 24) {
          throw new ServiceError(
            "Valid 3-digit code and department name (1–24 chars) required",
            400
          );
        }
        const isActive =
          payload.isActive === undefined
            ? true
            : parseStrictBoolean(payload.isActive);

        const updated = await db.$transaction(async (tx) => {
          const tenant = await tx.tenant.findUnique({ where: { id: tenantId } });
          const currentMap = isPlainRecord(tenant?.deptMapJson)
            ? { ...(tenant!.deptMapJson as Record<string, string>) }
            : {};
          if (isActive) {
            currentMap[code] = name;
          } else {
            delete currentMap[code];
            if (Object.keys(currentMap).length === 0) {
              throw new ServiceError(
                "At least one active department mapping is required",
                400
              );
            }
          }

          const row = await tx.department.update({
            where: { tenantId_code: { tenantId, code } },
            data: { name, isActive },
            select: { code: true, name: true, isActive: true, createdAt: true },
          });

          await tx.tenant.update({
            where: { id: tenantId },
            data: { deptMapJson: currentMap },
          });

          await tx.auditLog.create({
            data: {
              tenantId,
              actorUsername,
              action: "DB_UPDATE_DEPARTMENT",
              targetType: "Department",
              targetId: code,
              details: {
                summary: `Updated Department ${code} → '${name}' (active=${isActive})`,
              },
            },
          });
          return row;
        });

        await invalidateTenantConfigCache(tenantId);
        return updated;
      }
    } catch (err) {
      mapPrismaError(err, {
        notFound: `${table} record not found`,
        conflict: `Duplicate value conflicts with an existing ${table} record`,
      });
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

    try {
      if (table === "Student") {
        const regNo = key.regNo || "";
        const department = key.department || "";
        await db.$transaction(async (tx) => {
          await tx.student.delete({
            where: {
              tenantId_regNo_department: { tenantId, regNo, department },
            },
          });
          await tx.auditLog.create({
            data: {
              tenantId,
              actorUsername,
              action: "DB_DELETE_STUDENT",
              targetType: "Student",
              targetId: regNo,
              details: {
                summary: `Deleted student ${regNo} (${department}) from Student table`,
              },
            },
          });
        });
        return { ok: true };
      }

      if (table === "GraduatedStudent") {
        const regNo = key.regNo || "";
        const department = key.department || "";
        await db.$transaction(async (tx) => {
          await tx.graduatedStudent.delete({
            where: {
              tenantId_regNo_department: { tenantId, regNo, department },
            },
          });
          await tx.auditLog.create({
            data: {
              tenantId,
              actorUsername,
              action: "DB_DELETE_GRADUATED",
              targetType: "GraduatedStudent",
              targetId: regNo,
              details: {
                summary: `Deleted graduated student ${regNo} (${department})`,
              },
            },
          });
        });
        return { ok: true };
      }

      if (table === "LateEntry") {
        const id = key.id || "";
        await db.$transaction(async (tx) => {
          const existing = await tx.lateEntry.findFirst({ where: { id } });
          if (!existing) throw new ServiceError("Late entry not found", 404);
          const del = await tx.lateEntry.delete({ where: { id } });
          await tx.auditLog.create({
            data: {
              tenantId,
              actorUsername,
              action: "DB_DELETE_LATE_ENTRY",
              targetType: "LateEntry",
              targetId: id,
              details: {
                summary: `Deleted LateEntry for ${del.regNo} (${del.studentName}) on ${del.dateKey}`,
              },
            },
          });
        });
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
        await db.$transaction(async (tx) => {
          const deptCount = await tx.department.count();
          if (deptCount <= 1) {
            throw new ServiceError(
              "At least one department mapping is required",
              400
            );
          }
          await tx.department.delete({
            where: { tenantId_code: { tenantId, code } },
          });
          const tenant = await tx.tenant.findUnique({ where: { id: tenantId } });
          if (tenant && isPlainRecord(tenant.deptMapJson)) {
            const nextMap = { ...(tenant.deptMapJson as Record<string, string>) };
            delete nextMap[code];
            if (Object.keys(nextMap).length === 0) {
              throw new ServiceError(
                "At least one department mapping is required",
                400
              );
            }
            await tx.tenant.update({
              where: { id: tenantId },
              data: { deptMapJson: nextMap },
            });
          }
          await tx.auditLog.create({
            data: {
              tenantId,
              actorUsername,
              action: "DB_DELETE_DEPARTMENT",
              targetType: "Department",
              targetId: code,
              details: {
                summary: `Deleted Department ${code}`,
              },
            },
          });
        });
        await invalidateTenantConfigCache(tenantId);
        return { ok: true };
      }
    } catch (err) {
      mapPrismaError(err, { notFound: `${table} record not found` });
    }

    throw new ServiceError(`Direct delete not supported for ${table}`, 400);
  },

  async getOverview(tenantId: string, currentSessionId?: string) {
    assertTenantId(tenantId);
    const [users, sessions, logs, batches, config] = await Promise.all([
      adminService.listUsers(tenantId),
      adminService.listActiveSessions(tenantId, currentSessionId),
      adminService.listAuditLogs(tenantId, 50),
      adminService.getBatchSummaries(tenantId),
      getTenantConfigCached(tenantId, { bypassCache: true }),
    ]);

    return {
      users: users.map((u) => ({
        ...u,
        createdAt: u.createdAt.toISOString(),
      })),
      sessions,
      logs: logs.map((l) => ({
        ...l,
        details: (l.details as { summary?: string } | null) || null,
        createdAt: l.createdAt.toISOString(),
      })),
      activeStudentCount: batches.activeStudentCount,
      activeBatches: batches.activeBatches,
      graduatedBatches: batches.graduatedBatches,
      settings: config
        ? {
            collegeName: config.collegeName,
            cutoffTime: config.cutoffTime,
            deptMap: config.deptMap,
          }
        : undefined,
    };
  },
};
