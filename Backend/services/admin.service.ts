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

async function writeAudit(
  actorUsername: string,
  action: string,
  targetType: string,
  targetId?: string,
  details?: Record<string, unknown>
) {
  await prisma.auditLog
    .create({
      data: {
        actorUsername,
        action,
        targetType,
        targetId: targetId ?? null,
        details: details ? JSON.parse(JSON.stringify(details)) : undefined,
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

    await writeAudit(
      actorUsername,
      "BULK_IMPORT_STUDENTS",
      "Student",
      undefined,
      { importedCount, submittedCount: valid.length }
    );

    return { importedCount, submittedCount: valid.length };
  },

  /**
   * Resolves an UNREGISTERED student by adding them to the partitioned Student table
   * and updating all matching UNREGISTERED LateEntry rows to their official name.
   */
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

    await writeAudit(actorUsername, "RESOLVE_UNREGISTERED", "Student", regNo, {
      name,
      department,
      updatedEntriesCount: updatedEntries.count,
    });

    return { student, updatedEntriesCount: updatedEntries.count };
  },

  /**
   * Archives a graduated batchYear from partitioned Student table into GraduatedStudent.
   */
  async archiveGraduatedBatch(actorUsername: string, batchYear: number) {
    if (!batchYear || batchYear < 2000 || batchYear > 2100) {
      throw new ServiceError("Valid batchYear is required", 400);
    }

    const students = await prisma.student.findMany({
      where: { batchYear },
    });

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
      prisma.student.deleteMany({
        where: { batchYear },
      }),
    ]);

    await writeAudit(
      actorUsername,
      "ARCHIVE_GRADUATED_BATCH",
      "GraduatedStudent",
      String(batchYear),
      { archivedCount: students.length }
    );

    return { archivedCount: students.length };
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

    await writeAudit(actorUsername, "CREATE_USER", "User", created.id, {
      username: created.username,
      role: created.role,
    });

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
    await prisma.user.update({ where: { id }, data: { passwordHash } });
    await writeAudit(actorUsername, "RESET_PASSWORD", "User", id);
  },

  async deleteUser(actorUsername: string, id: string, actingUserId: string) {
    if (!id) throw new ServiceError("User id is required", 400);
    if (id === actingUserId) {
      throw new ServiceError("Cannot delete your own active account", 400);
    }
    await prisma.user.delete({ where: { id } });
    await writeAudit(actorUsername, "DELETE_USER", "User", id);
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
    await writeAudit(actorUsername, "UPDATE_SETTINGS", "SystemConfig", "1");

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
      { deletedCount: result.count }
    );
    return { deletedCount: result.count };
  },

  async listAuditLogs(limit = 25) {
    return prisma.auditLog.findMany({
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  },
};
