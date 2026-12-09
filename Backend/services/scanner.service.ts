import {
  getTenantConfigCached,
  getTenantDb,
} from "../../Database/client";
import {
  calculateMinutesLate,
  EntryReasonCode,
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
  entryReason?: string;
}

const VALID_REASONS = new Set<EntryReasonCode>([
  "QR_SCAN",
  "NO_ID_CARD",
  "DAMAGED_QR",
]);

function normalizeReason(reason?: string | null): EntryReasonCode {
  const upper = (reason || "").trim().toUpperCase() as EntryReasonCode;
  return VALID_REASONS.has(upper) ? upper : "QR_SCAN";
}

export const scannerService = {
  async getStudentCache(tenantId: string) {
    if (!tenantId) throw new ServiceError("Campus session required", 403);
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
      students: studentMap,
      cutoffTime: config.cutoffTime,
      deptMap: config.deptMap,
    };
  },

  async recordLateEntry(
    tenantId: string,
    regNoRaw: string,
    recordedBy: string,
    timestampRaw?: string,
    entryReasonRaw?: string
  ) {
    if (!tenantId) throw new ServiceError("Campus session required", 403);
    const db = getTenantDb(tenantId);

    const regNo = regNoRaw.trim();
    const scanDate = timestampRaw ? new Date(timestampRaw) : new Date();
    const entryReason = normalizeReason(entryReasonRaw);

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
        entryReason,
        recordedBy,
      },
    });

    return {
      id: entry.id,
      regNo: entry.regNo,
      studentName: entry.studentName,
      department: entry.department,
      yearOfStudy: entry.yearOfStudy,
      timestamp: entry.timestamp.toISOString(),
      dateKey: entry.dateKey,
      minutesLate: entry.minutesLate,
      entryReason: entry.entryReason,
      recordedBy: entry.recordedBy,
    };
  },

  async syncOfflineEntries(
    tenantId: string,
    entries: OfflineSyncInput[],
    recordedBy: string
  ) {
    if (!tenantId) throw new ServiceError("Campus session required", 403);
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
        entryReason: normalizeReason(e.entryReason),
        recordedBy,
      }));

    const result = await db.lateEntry.createMany({
      data: validData,
      skipDuplicates: true,
    });

    return { syncedCount: result.count };
  },

  async updateEntryReason(
    tenantId: string,
    actorUsername: string,
    input: {
      id?: string;
      regNo?: string;
      dateKey?: string;
      entryReason: string;
    }
  ) {
    if (!tenantId) throw new ServiceError("Campus session required", 403);
    const reason = (input.entryReason || "").trim().toUpperCase();
    if (reason !== "NO_ID_CARD" && reason !== "DAMAGED_QR") {
      throw new ServiceError(
        "Reason must be NO_ID_CARD or DAMAGED_QR",
        400
      );
    }

    const db = getTenantDb(tenantId);
    const todayKey = getISTParts().dateKey;

    let target = null;
    if (input.id && !input.id.startsWith("offline-")) {
      target = await db.lateEntry.findFirst({ where: { id: input.id } });
    }
    if (!target && input.regNo && /^\d{12}$/.test(input.regNo.trim())) {
      const lookupDateKey = input.dateKey?.trim() || todayKey;
      target = await db.lateEntry.findUnique({
        where: {
          tenantId_regNo_dateKey: {
            tenantId,
            regNo: input.regNo.trim(),
            dateKey: lookupDateKey,
          },
        },
      });
    }

    if (!target) {
      throw new ServiceError("Today's attendance entry not found", 404);
    }
    if (target.dateKey !== todayKey) {
      throw new ServiceError(
        "Only today's entries can be updated from the scanner",
        403
      );
    }

    const updated = await db.lateEntry.update({
      where: { id: target.id },
      data: { entryReason: reason },
      select: {
        id: true,
        regNo: true,
        studentName: true,
        department: true,
        yearOfStudy: true,
        timestamp: true,
        dateKey: true,
        minutesLate: true,
        entryReason: true,
        recordedBy: true,
      },
    });

    await db.auditLog
      .create({
        data: {
          tenantId,
          actorUsername,
          action: "UPDATE_ENTRY_REASON",
          targetType: "LateEntry",
          targetId: updated.id,
          details: {
            summary: `Changed manual entry reason for ${updated.regNo} (${updated.studentName}) from ${target.entryReason} to ${reason}`,
            previousReason: target.entryReason,
            newReason: reason,
          },
        },
      })
      .catch(() => {});

    return {
      ...updated,
      timestamp: updated.timestamp.toISOString(),
    };
  },
};
