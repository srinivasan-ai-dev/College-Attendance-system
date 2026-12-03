import bcrypt from "bcryptjs";
import { Role } from "@prisma/client";
import {
  getSystemConfigCached,
  invalidateSystemConfigCache,
  prisma,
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
  | "SystemConfig"
  | "AuditLog";

export interface DbQueryParams {
  table: DbTableName;
  department?: string;
  batchYear?: string;
  dateKey?: string;
  role?: string;
  search?: string;
}

async function writeAudit(
  actorUsername: string,
  action: string,
  targetType: string,
  targetId: string | undefined,
  summary: string,
  extra?: Record<string, unknown>
) {
  await prisma.auditLog
    .create({
      data: {
        actorUsername,
        action,
        targetType,
        targetId: targetId ?? null,
        details: JSON.parse(JSON.stringify({ summary, ...(extra || {}) })),
      },
    })
    .catch(() => {});
}

export const adminService = {
  async bulkImportStudents(
    students: StudentImportInput[],
    actorUsername: string
  ) {
    const valid = students
      .filter((s) => /^\d{12}$/.test(s.regNo) && s.name && s.department)
      .map((s) => ({
        regNo: s.regNo.trim(),
        name: s.name.trim().toUpperCase(),
        department: s.department.trim().toUpperCase(),
        batchYear: Number(s.batchYear),
      }));

    if (valid.length === 0) {
      throw new ServiceError("No valid student rows provided", 400);
    }

    let importedCount = 0;
    const CHUNK_SIZE = 500;
    for (let i = 0; i < valid.length; i += CHUNK_SIZE) {
      const chunk = valid.slice(i, i + CHUNK_SIZE);
      const result = await prisma.student.createMany({
        data: chunk,
        skipDuplicates: true,
      });
      importedCount += result.count;
    }

    const depts = Array.from(new Set(valid.map((s) => s.department))).join(", ");
    await writeAudit(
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
    actorUsername: string,
    input: { regNo: string; name: string; department?: string }
  ) {
    const regNo = input.regNo.trim();
    const name = input.name.trim().toUpperCase();
    if (!/^\d{12}$/.test(regNo) || !name) {
      throw new ServiceError(
        "Valid 12-digit Register No and Student Name are required",
        400
      );
    }

    const config = await getSystemConfigCached();
    const parsed = parseRegisterNumber(regNo, config.deptMap);
    if (!parsed) {
      throw new ServiceError("Invalid 12-digit Register Number", 400);
    }

    const department =
      input.department?.trim().toUpperCase() || parsed.department;
    const batchYear = parsed.batchYear;

    const [student, updatedEntries] = await prisma.$transaction([
      prisma.student.upsert({
        where: { regNo_department: { regNo, department } },
        update: { name, batchYear },
        create: { regNo, name, department, batchYear },
      }),
      prisma.lateEntry.updateMany({
        where: { regNo, studentName: "UNREGISTERED" },
        data: { studentName: name, department },
      }),
    ]);

    await writeAudit(
      actorUsername,
      "RESOLVE_UNREGISTERED",
      "Student",
      regNo,
      `Registered ${regNo} as '${name}' (${department}) and updated ${updatedEntries.count} late entry record(s)`,
      { name, department, updatedEntriesCount: updatedEntries.count }
    );

    return { student, updatedEntriesCount: updatedEntries.count };
  },

  async getBatchSummaries() {
    const [activeGroups, graduatedGroups] = await Promise.all([
      prisma.student.groupBy({
        by: ["batchYear"],
        _count: { regNo: true },
        orderBy: { batchYear: "asc" },
      }),
      prisma.graduatedStudent.groupBy({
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

  async archiveGraduatedBatch(actorUsername: string, batchYear: number) {
    if (!batchYear || batchYear < 2000 || batchYear > 2100) {
      throw new ServiceError("Valid batchYear is required", 400);
    }

    const students = await prisma.student.findMany({ where: { batchYear } });
    if (students.length === 0) {
      return { archivedCount: 0 };
    }

    await prisma.$transaction([
      prisma.graduatedStudent.createMany({
        data: students.map((s) => ({
          regNo: s.regNo,
          name: s.name,
          department: s.department,
          batchYear: s.batchYear,
        })),
        skipDuplicates: true,
      }),
      prisma.student.deleteMany({ where: { batchYear } }),
    ]);

    await writeAudit(
      actorUsername,
      "ARCHIVE_PASSED_OUT_BATCH",
      "GraduatedStudent",
      String(batchYear),
      `Marked ${batchYear} batch as passed out — archived ${students.length} student(s) to GraduatedStudent`,
      { archivedCount: students.length }
    );

    return { archivedCount: students.length };
  },

  async restoreGraduatedBatch(actorUsername: string, batchYear: number) {
    if (!batchYear || batchYear < 2000 || batchYear > 2100) {
      throw new ServiceError("Valid batchYear is required", 400);
    }

    const graduated = await prisma.graduatedStudent.findMany({
      where: { batchYear },
    });
    if (graduated.length === 0) {
      return { restoredCount: 0 };
    }

    await prisma.$transaction([
      prisma.student.createMany({
        data: graduated.map((s) => ({
          regNo: s.regNo,
          name: s.name,
          department: s.department,
          batchYear: s.batchYear,
        })),
        skipDuplicates: true,
      }),
      prisma.graduatedStudent.deleteMany({ where: { batchYear } }),
    ]);

    await writeAudit(
      actorUsername,
      "RESTORE_GRADUATED_BATCH",
      "Student",
      String(batchYear),
      `Restored ${graduated.length} student(s) from ${batchYear} graduated archive back to active Student table`,
      { restoredCount: graduated.length }
    );

    return { restoredCount: graduated.length };
  },

  async listUsers() {
    return prisma.user.findMany({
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
    actorUsername: string,
    input: {
      username: string;
      password: string;
      role: Role;
      department?: string | null;
    }
  ) {
    const username = input.username.trim();
    if (!username || input.password.length < 6) {
      throw new ServiceError(
        "Username and password (min 6 chars) are required",
        400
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
      const existingDeanCount = await prisma.user.count({
        where: { role: Role.DEAN },
      });
      if (existingDeanCount >= 1) {
        throw new ServiceError(
          "Only 1 Dean account is allowed. Delete or reset the existing Dean account first.",
          409
        );
      }
    }

    const existing = await prisma.user.findUnique({ where: { username } });
    if (existing) {
      throw new ServiceError("Username already exists", 409);
    }

    const passwordHash = await bcrypt.hash(input.password, 10);
    const created = await prisma.user.create({
      data: { username, passwordHash, role: input.role, department },
      select: {
        id: true,
        username: true,
        role: true,
        department: true,
        createdAt: true,
      },
    });

    await writeAudit(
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
    actorUsername: string,
    id: string,
    password: string
  ) {
    if (!id || password.length < 6) {
      throw new ServiceError(
        "User id and password (min 6 chars) are required",
        400
      );
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const target = await prisma.user.update({
      where: { id },
      data: { passwordHash },
      select: { username: true },
    });

    await writeAudit(
      actorUsername,
      "RESET_PASSWORD",
      "User",
      target.username,
      `Reset password for user '${target.username}'`
    );
  },

  async deleteUser(actorUsername: string, id: string, actingUserId: string) {
    if (!id) throw new ServiceError("User id is required", 400);
    if (id === actingUserId) {
      throw new ServiceError("Cannot delete your own active account", 400);
    }
    const deleted = await prisma.user.delete({
      where: { id },
      select: { username: true, role: true },
    });

    await writeAudit(
      actorUsername,
      "DELETE_USER",
      "User",
      deleted.username,
      `Deleted ${deleted.role} account '${deleted.username}'`
    );
  },

  async updateSettings(
    actorUsername: string,
    input: {
      collegeName?: string;
      cutoffTime?: string;
      deptMapJson?: Record<string, string>;
    }
  ) {
    const collegeName =
      typeof input.collegeName === "string" && input.collegeName.trim()
        ? input.collegeName.trim()
        : "Anna University Regional Campus";
    const cutoffTime =
      typeof input.cutoffTime === "string" &&
      /^\d{2}:\d{2}$/.test(input.cutoffTime)
        ? input.cutoffTime
        : "09:00";

    const updated = await prisma.systemConfig.upsert({
      where: { id: 1 },
      update: {
        collegeName,
        cutoffTime,
        ...(input.deptMapJson ? { deptMapJson: input.deptMapJson } : {}),
      },
      create: {
        id: 1,
        collegeName,
        cutoffTime,
        deptMapJson: input.deptMapJson || {},
      },
    });

    if (input.deptMapJson) {
      const entries = Object.entries(input.deptMapJson);
      for (const [code, name] of entries) {
        if (!code || !name) continue;
        await prisma.department.upsert({
          where: { code },
          update: { name: String(name).trim().toUpperCase(), isActive: true },
          create: {
            code,
            name: String(name).trim().toUpperCase(),
            isActive: true,
          },
        });
      }
      const activeCodes = entries.map(([c]) => c);
      await prisma.department.updateMany({
        where: { code: { notIn: activeCodes } },
        data: { isActive: false },
      });
    }

    invalidateSystemConfigCache();
    await writeAudit(
      actorUsername,
      "UPDATE_SETTINGS",
      "SystemConfig",
      "1",
      `Updated college config: cutoff=${cutoffTime}, name='${collegeName}', departments=${Object.keys(
        input.deptMapJson || {}
      ).join("/")}`
    );

    return updated;
  },

  async purgeOldRecords(actorUsername: string) {
    const oneYearAgo = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000);
    const result = await prisma.lateEntry.deleteMany({
      where: { timestamp: { lt: oneYearAgo } },
    });
    await writeAudit(
      actorUsername,
      "PURGE_OLD_RECORDS",
      "LateEntry",
      undefined,
      `Purged ${result.count} late entry record(s) older than 365 days`,
      { deletedCount: result.count }
    );
    return { deletedCount: result.count };
  },

  async listAuditLogs(limit = 30) {
    return prisma.auditLog.findMany({
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  },

  /**
   * Filter-only Super Admin Database Explorer across all 7 tables.
   * Requires at least one active filter to prevent unfiltered full-DB dumps.
   */
  async queryDatabase(params: DbQueryParams) {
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

    if (!hasAnyFilter) {
      throw new ServiceError(
        "Apply at least one filter (Department, Batch Year, Date, Role, or Search) to inspect records",
        400
      );
    }

    switch (params.table) {
      case "Student": {
        const rows = await prisma.student.findMany({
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
          orderBy: [{ department: "asc" }, { regNo: "asc" }],
          take: 250,
        });
        return { rows };
      }
      case "GraduatedStudent": {
        const rows = await prisma.graduatedStudent.findMany({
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
          orderBy: [{ batchYear: "desc" }, { regNo: "asc" }],
          take: 250,
        });
        return { rows };
      }
      case "LateEntry": {
        const rows = await prisma.lateEntry.findMany({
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
          orderBy: { timestamp: "desc" },
          take: 250,
        });
        return { rows };
      }
      case "User": {
        const rows = await prisma.user.findMany({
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
        const rows = await prisma.department.findMany({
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
          orderBy: { code: "asc" },
        });
        return { rows };
      }
      case "SystemConfig": {
        const rows = await prisma.systemConfig.findMany();
        return { rows };
      }
      case "AuditLog": {
        const rows = await prisma.auditLog.findMany({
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
          orderBy: { createdAt: "desc" },
          take: 200,
        });
        return { rows };
      }
      default:
        throw new ServiceError("Unsupported table", 400);
    }
  },

  /**
   * Super Admin direct record editing across DB tables.
   */
  async updateDbRecord(
    actorUsername: string,
    table: DbTableName,
    payload: Record<string, unknown>
  ) {
    if (table === "Student") {
      const regNo = String(payload.regNo || "").trim();
      const department = String(payload.department || "").trim().toUpperCase();
      const name = String(payload.name || "").trim().toUpperCase();
      const batchYear = Number(payload.batchYear);
      if (!/^\d{12}$/.test(regNo) || !department || !name) {
        throw new ServiceError("Valid regNo, department, and name required", 400);
      }
      const updated = await prisma.student.update({
        where: { regNo_department: { regNo, department } },
        data: { name, ...(!Number.isNaN(batchYear) ? { batchYear } : {}) },
      });
      await writeAudit(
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
      const studentName = String(payload.studentName || "").trim().toUpperCase();
      const department = String(payload.department || "").trim().toUpperCase();
      const minutesLate = Number(payload.minutesLate);
      const updated = await prisma.lateEntry.update({
        where: { id },
        data: {
          ...(studentName ? { studentName } : {}),
          ...(department ? { department } : {}),
          ...(!Number.isNaN(minutesLate) ? { minutesLate } : {}),
        },
      });
      await writeAudit(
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
      const updated = await prisma.department.update({
        where: { code },
        data: { name, isActive },
      });
      await writeAudit(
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

  /**
   * Super Admin direct record deletion across DB tables.
   */
  async deleteDbRecord(
    actorUsername: string,
    actingUserId: string,
    table: DbTableName,
    key: Record<string, string>
  ) {
    if (table === "Student") {
      const regNo = key.regNo || "";
      const department = key.department || "";
      await prisma.student.delete({
        where: { regNo_department: { regNo, department } },
      });
      await writeAudit(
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
      await prisma.graduatedStudent.delete({ where: { regNo } });
      await writeAudit(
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
      const del = await prisma.lateEntry.delete({ where: { id } });
      await writeAudit(
        actorUsername,
        "DB_DELETE_LATE_ENTRY",
        "LateEntry",
        id,
        `Deleted LateEntry for ${del.regNo} (${del.studentName}) on ${del.dateKey}`
      );
      return { ok: true };
    }

    if (table === "User") {
      await adminService.deleteUser(actorUsername, key.id || "", actingUserId);
      return { ok: true };
    }

    if (table === "Department") {
      const code = key.code || "";
      await prisma.department.delete({ where: { code } });
      await writeAudit(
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
