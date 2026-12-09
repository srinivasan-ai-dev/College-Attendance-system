import { Prisma } from "@prisma/client";
import {
  getTenantConfigCached,
  getTenantDb,
} from "../../Database/client";
import {
  calculateMinutesLate,
  EntryReasonCode,
  getISTParts,
  parseRegisterNumber,
  parseValidDate,
  sanitizeCsvUnsafeText,
} from "../shared/auParser";
import { ServiceError } from "../shared/httpServer";
import { mapPrismaError } from "../shared/prismaErrors";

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

function validateScanTimestamp(scanDate: Date): void {
  const ms = scanDate.getTime();
  const now = Date.now();
  if (ms > now + 5 * 60_000) {
    throw new ServiceError("Timestamp cannot be in the future", 400);
  }
  if (ms < now - 365 * 86400_000) {
    throw new ServiceError("Timestamp is too old to record", 400);
  }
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
        orderBy: [{ department: "asc" }, { regNo: "asc" }],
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
    if (!/^\d{12}$/.test(regNo)) {
      throw new ServiceError("Invalid 12-digit Register Number", 400);
    }

    const scanDate = timestampRaw ? parseValidDate(timestampRaw) : new Date();
    if (!scanDate) {
      throw new ServiceError("Invalid timestamp format", 400);
    }
    validateScanTimestamp(scanDate);

    const entryReason = normalizeReason(entryReasonRaw);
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

    try {
      const entry = await db.lateEntry.create({
        data: {
          tenantId,
          regNo,
          studentName: sanitizeCsvUnsafeText(student?.name ?? "UNREGISTERED") || "UNREGISTERED",
          department:
            sanitizeCsvUnsafeText(student?.department ?? parsed.department) ||
            parsed.department,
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
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === "P2002"
      ) {
        const dup = await db.lateEntry.findUnique({
          where: { tenantId_regNo_dateKey: { tenantId, regNo, dateKey } },
          select: { timestamp: true },
        });
        throw new ServiceError("Already logged today", 409, {
          existingTimestamp: dup?.timestamp.toISOString(),
        });
      }
      throw err;
    }
  },

  async syncOfflineEntries(
    tenantId: string,
    entries: OfflineSyncInput[],
    recordedBy: string
  ) {
    if (!tenantId) throw new ServiceError("Campus session required", 403);
    if (!Array.isArray(entries) || entries.length === 0) {
      return { syncedCount: 0, skippedCount: 0 };
    }
    if (entries.length > 500) {
      throw new ServiceError("Sync batch exceeds 500 entry limit", 400);
    }

    const db = getTenantDb(tenantId);
    const config = await getTenantConfigCached(tenantId);
    const now = Date.now();

    const sanitized: Array<{
      regNo: string;
      studentName: string;
      department: string;
      yearOfStudy: number;
      timestamp: Date;
      dateKey: string;
      minutesLate: number;
      entryReason: EntryReasonCode;
    }> = [];

    let skippedCount = 0;

    for (const e of entries) {
      if (!e || typeof e !== "object") {
        skippedCount += 1;
        continue;
      }
      const regNo = typeof e.regNo === "string" ? e.regNo.trim() : "";
      const ts = parseValidDate(e.timestamp);
      if (
        !/^\d{12}$/.test(regNo) ||
        !ts ||
        ts.getTime() > now + 5 * 60_000 ||
        ts.getTime() < now - 365 * 86400_000
      ) {
        skippedCount += 1;
        continue;
      }

      // Compute canonical IST dateKey & yearOfStudy server-side from timestamp & regNo
      const { dateKey } = getISTParts(ts);
      const parsed = config ? parseRegisterNumber(regNo, config.deptMap, ts) : null;
      const clientName =
        typeof e.studentName === "string"
          ? sanitizeCsvUnsafeText(e.studentName).toUpperCase()
          : "";
      const clientDept =
        typeof e.department === "string"
          ? sanitizeCsvUnsafeText(e.department).toUpperCase()
          : "";
      const minutesLateRaw = Number(e.minutesLate);
      const minutesLate = Number.isFinite(minutesLateRaw)
        ? Math.min(1440, Math.max(0, Math.round(minutesLateRaw)))
        : calculateMinutesLate(ts, config?.cutoffTime || "09:00");

      sanitized.push({
        regNo,
        studentName: clientName || "UNREGISTERED",
        department: clientDept || parsed?.department || "UNKNOWN",
        yearOfStudy: parsed?.yearOfStudy || 1,
        timestamp: ts,
        dateKey,
        minutesLate,
        entryReason: normalizeReason(e.entryReason),
      });
    }

    if (sanitized.length === 0) {
      return { syncedCount: 0, skippedCount };
    }

    // Resolve authoritative names/departments from DB when available
    const uniqueRegNos = Array.from(new Set(sanitized.map((s) => s.regNo)));
    const dbStudents = await db.student.findMany({
      where: { regNo: { in: uniqueRegNos } },
      select: { regNo: true, name: true, department: true },
    });
    const studentLookup = new Map(dbStudents.map((s) => [s.regNo, s]));

    const validData = sanitized.map((s) => {
      const matched = studentLookup.get(s.regNo);
      return {
        tenantId,
        regNo: s.regNo,
        studentName: matched?.name || s.studentName || "UNREGISTERED",
        department: matched?.department || s.department,
        yearOfStudy: s.yearOfStudy,
        timestamp: s.timestamp,
        dateKey: s.dateKey,
        minutesLate: s.minutesLate,
        entryReason: s.entryReason,
        recordedBy,
      };
    });

    const CHUNK = 500;
    let syncedCount = 0;
    for (let i = 0; i < validData.length; i += CHUNK) {
      const chunk = validData.slice(i, i + CHUNK);
      const result = await db.lateEntry.createMany({
        data: chunk,
        skipDuplicates: true,
      });
      syncedCount += result.count;
    }

    return { syncedCount, skippedCount };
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
      throw new ServiceError("Reason must be NO_ID_CARD or DAMAGED_QR", 400);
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

    try {
      const updated = await db.$transaction(async (tx) => {
        const row = await tx.lateEntry.update({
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
        await tx.auditLog.create({
          data: {
            tenantId,
            actorUsername,
            action: "UPDATE_ENTRY_REASON",
            targetType: "LateEntry",
            targetId: row.id,
            details: {
              summary: `Changed manual entry reason for ${row.regNo} (${row.studentName}) from ${target.entryReason} to ${reason}`,
              previousReason: target.entryReason,
              newReason: reason,
            },
          },
        });
        return row;
      });

      return {
        ...updated,
        timestamp: updated.timestamp.toISOString(),
      };
    } catch (err) {
      mapPrismaError(err, { notFound: "Today's attendance entry not found" });
    }
  },
};
