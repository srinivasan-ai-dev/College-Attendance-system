import { getSystemConfigCached, prisma } from "../../Database/client";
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
  async getStudentCache() {
    const [students, config] = await Promise.all([
      prisma.student.findMany({
        select: {
          regNo: true,
          name: true,
          department: true,
          batchYear: true,
        },
      }),
      getSystemConfigCached(),
    ]);

    const studentMap: Record<
      string,
      { regNo: string; name: string; department: string; batchYear: number }
    > = {};

    for (const s of students) {
      studentMap[s.regNo] = s;
    }

    return {
      students: studentMap,
      cutoffTime: config.cutoffTime,
      deptMap: config.deptMap,
    };
  },

  async recordLateEntry(
    regNoRaw: string,
    recordedBy: string,
    timestampRaw?: string
  ) {
    const regNo = regNoRaw.trim();
    const scanDate = timestampRaw ? new Date(timestampRaw) : new Date();

    if (!/^\d{12}$/.test(regNo)) {
      throw new ServiceError("Invalid 12-digit Register Number", 400);
    }

    const { dateKey } = getISTParts(scanDate);

    const existing = await prisma.lateEntry.findUnique({
      where: { regNo_dateKey: { regNo, dateKey } },
    });

    if (existing) {
      throw new ServiceError("Already logged today", 409, {
        existingTimestamp: existing.timestamp.toISOString(),
      });
    }

    const config = await getSystemConfigCached();
    const parsed = parseRegisterNumber(regNo, config.deptMap, scanDate);
    if (!parsed) {
      throw new ServiceError("Could not parse Register Number", 400);
    }

    // Query partitioned Student table with partition pruning on department
    const student = await prisma.student.findUnique({
      where: {
        regNo_department: { regNo, department: parsed.department },
      },
    });

    const entry = await prisma.lateEntry.create({
      data: {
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

  async syncOfflineEntries(entries: OfflineSyncInput[], recordedBy: string) {
    if (!Array.isArray(entries) || entries.length === 0) {
      return { syncedCount: 0 };
    }

    const validData = entries
      .filter((e) => /^\d{12}$/.test(e.regNo) && e.dateKey && e.timestamp)
      .map((e) => ({
        regNo: e.regNo,
        studentName: e.studentName || "UNREGISTERED",
        department: e.department || "UNKNOWN",
        yearOfStudy: Number(e.yearOfStudy) || 1,
        timestamp: new Date(e.timestamp),
        dateKey: e.dateKey,
        minutesLate: Math.max(0, Number(e.minutesLate) || 0),
        recordedBy,
      }));

    const result = await prisma.lateEntry.createMany({
      data: validData,
      skipDuplicates: true,
    });

    return { syncedCount: result.count };
  },
};
