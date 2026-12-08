import {
  getTenantConfigCached,
  getTenantDb,
} from "../../Database/client";
import {
  calculateMinutesLate,
  getISTParts,
  parseRegisterNumber,
} from "../shared/auParser";
import { ServiceError } from "../shared/httpServer";

export interface OfflineSyncInput {
  regNo: string;
  studentName: string;
  department: string;
  yearOfStudy: number;
  timestamp: string;
  dateKey: string;
  minutesLate: number;
}

export const scannerService = {
  async getStudentCache(tenantId: string) {
    if (!tenantId) throw new ServiceError("Tenant context required", 403);
    const db = getTenantDb(tenantId);

    const [students, config] = await Promise.all([
      db.student.findMany({
        select: {
          regNo: true,
          name: true,
          department: true,
          batchYear: true,
        },
      }),
      getTenantConfigCached(tenantId),
    ]);

    if (!config) throw new ServiceError("College configuration not found", 404);

    const studentMap: Record<
      string,
      { regNo: string; name: string; department: string; batchYear: number }
    > = {};

    for (const s of students) {
      studentMap[s.regNo] = s;
    }

    return {
      tenantId,
      tenantSlug: config.slug,
      students: studentMap,
      cutoffTime: config.cutoffTime,
      deptMap: config.deptMap,
    };
  },

  async recordLateEntry(
    tenantId: string,
    regNoRaw: string,
    recordedBy: string,
    timestampRaw?: string
  ) {
    if (!tenantId) throw new ServiceError("Tenant context required", 403);
    const db = getTenantDb(tenantId);

    const regNo = regNoRaw.trim();
    const scanDate = timestampRaw ? new Date(timestampRaw) : new Date();

    if (!/^\d{12}$/.test(regNo)) {
      throw new ServiceError("Invalid 12-digit Register Number", 400);
    }

    const { dateKey } = getISTParts(scanDate);

    const existing = await db.lateEntry.findUnique({
      where: {
        tenantId_regNo_dateKey: { tenantId, regNo, dateKey },
      },
    });

    if (existing) {
      throw new ServiceError("Already logged today", 409, {
        existingTimestamp: existing.timestamp.toISOString(),
      });
    }

    const config = await getTenantConfigCached(tenantId);
    if (!config) throw new ServiceError("College configuration not found", 404);

    const parsed = parseRegisterNumber(regNo, config.deptMap, scanDate);
    if (!parsed) {
      throw new ServiceError("Could not parse Register Number", 400);
    }

    // Partition-pruned PK lookup first, fallback to tenant-indexed regNo lookup
    let student = await db.student.findUnique({
      where: {
        tenantId_regNo_department: {
          tenantId,
          regNo,
          department: parsed.department,
        },
      },
    });
    if (!student) {
      student = await db.student.findFirst({ where: { regNo } });
    }

    const entry = await db.lateEntry.create({
      data: {
        tenantId,
        regNo,
        studentName: student?.name ?? "UNREGISTERED",
        department: student?.department ?? parsed.department,
        yearOfStudy: parsed.yearOfStudy,
        timestamp: scanDate,
        dateKey,
        minutesLate: calculateMinutesLate(scanDate, config.cutoffTime),
        recordedBy,
      },
    });

    return {
      ...entry,
      timestamp: entry.timestamp.toISOString(),
    };
  },

  async syncOfflineEntries(
    tenantId: string,
    entries: OfflineSyncInput[],
    recordedBy: string
  ) {
    if (!tenantId) throw new ServiceError("Tenant context required", 403);
    if (!Array.isArray(entries) || entries.length === 0) {
      return { syncedCount: 0 };
    }

    const db = getTenantDb(tenantId);

    const validData = entries
      .filter((e) => /^\d{12}$/.test(e.regNo) && e.dateKey && e.timestamp)
      .map((e) => ({
        tenantId,
        regNo: e.regNo,
        studentName: e.studentName || "UNREGISTERED",
        department: e.department || "UNKNOWN",
        yearOfStudy: Number(e.yearOfStudy) || 1,
        timestamp: new Date(e.timestamp),
        dateKey: e.dateKey,
        minutesLate: Math.max(0, Number(e.minutesLate) || 0),
        recordedBy,
      }));

    const result = await db.lateEntry.createMany({
      data: validData,
      skipDuplicates: true,
    });

    return { syncedCount: result.count };
  },
};
