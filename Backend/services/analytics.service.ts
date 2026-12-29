import { getTenantConfigCached, getTenantDb } from "../../Database/client";
import { getISTParts, sanitizeCsvUnsafeText } from "../shared/auParser";
import type { AuthUser } from "../shared/authMiddleware";
import { ServiceError } from "../shared/httpServer";
import { mapPrismaError } from "../shared/prismaErrors";

export interface ReportFilters {
  range?: string;
  year?: string;
  department?: string;
  search?: string;
  sort?: string;
  unregisteredOnly?: boolean;
}

const MAX_REPORT_ROWS = 2500;

function getStartDateKey(range: string, now: Date): string {
  if (range === "7d") {
    return getISTParts(new Date(now.getTime() - 6 * 86400000)).dateKey;
  }
  if (range === "30d") {
    return getISTParts(new Date(now.getTime() - 29 * 86400000)).dateKey;
  }
  return getISTParts(now).dateKey;
}

function requireTenantId(user: AuthUser): string {
  if (!user.tenantId || user.role === "CEO") {
    throw new ServiceError("Campus-scoped role required", 403);
  }
  return user.tenantId;
}

export const analyticsService = {
  async getAttendanceReport(user: AuthUser, filters: ReportFilters) {
    const tenantId = requireTenantId(user);
    const db = getTenantDb(tenantId);

    const now = new Date();
    const range = filters.range || "today";
    const yearFilter = filters.year || "all";
    const startDateKey = getStartDateKey(range, now);
    const todayDateKey = getISTParts(now).dateKey;
    const search = (filters.search || "").trim();

    const dateFilter =
      range === "today" || user.role === "SECURITY"
        ? todayDateKey
        : { gte: startDateKey, lte: todayDateKey };

    const where: {
      dateKey: { gte: string; lte: string } | string;
      department?: string;
      yearOfStudy?: number;
      studentName?: string;
      OR?: Array<
        | { regNo: { contains: string; mode: "insensitive" } }
        | { studentName: { contains: string; mode: "insensitive" } }
      >;
    } = {
      dateKey: dateFilter,
    };

    if (user.role === "STAFF") {
      if (!user.department) {
        throw new ServiceError("Staff department not configured", 403);
      }
      where.department = user.department;
    } else if (user.role === "DEAN" || user.role === "SUPER_ADMIN") {
      if (filters.department && filters.department !== "all") {
        where.department = filters.department;
      }
    }

    if (yearFilter !== "all") {
      const parsedYear = parseInt(yearFilter, 10);
      if (!Number.isNaN(parsedYear) && parsedYear >= 1 && parsedYear <= 5) {
        where.yearOfStudy = parsedYear;
      }
    }

    if (filters.unregisteredOnly) {
      where.studentName = "UNREGISTERED";
    }

    if (search) {
      where.OR = [
        { regNo: { contains: search, mode: "insensitive" } },
        { studentName: { contains: search, mode: "insensitive" } },
      ];
    }

    const deptGroupWhere = {
      dateKey: dateFilter,
      ...(where.yearOfStudy ? { yearOfStudy: where.yearOfStudy } : {}),
      ...(filters.unregisteredOnly ? { studentName: "UNREGISTERED" } : {}),
      ...(where.OR ? { OR: where.OR } : {}),
    };

    const [rawEntries, deptGrouped, agg, regNoGroupedRange] = await Promise.all([
      db.lateEntry.findMany({
        where,
        orderBy: { timestamp: "desc" },
        take: MAX_REPORT_ROWS + 1,
      }),
      user.role === "DEAN" || user.role === "SUPER_ADMIN"
        ? db.lateEntry.groupBy({
            by: ["department"],
            where: deptGroupWhere,
            _count: { id: true },
          })
        : Promise.resolve([]),
      db.lateEntry.aggregate({
        where,
        _count: { id: true },
        _avg: { minutesLate: true },
      }),
      range === "today" || user.role === "SECURITY"
        ? Promise.resolve([])
        : db.lateEntry.groupBy({
            by: ["regNo"],
            where,
            _count: { id: true },
          }),
    ]);

    const truncated = rawEntries.length > MAX_REPORT_ROWS;
    const boundedEntries = truncated
      ? rawEntries.slice(0, MAX_REPORT_ROWS)
      : rawEntries;

    const repeatCounts = new Map<string, number>();
    let repeatOffenders = 0;

    if (range === "today" && user.role !== "SECURITY") {
      const todayRegNos = Array.from(new Set(boundedEntries.map((e) => e.regNo)));
      if (todayRegNos.length > 0) {
        const start30dKey = getStartDateKey("30d", now);
        const monthlyGroups = await db.lateEntry.groupBy({
          by: ["regNo"],
          where: {
            dateKey: { gte: start30dKey, lte: todayDateKey },
            regNo: { in: todayRegNos },
          },
          _count: { id: true },
        });
        for (const g of monthlyGroups) {
          repeatCounts.set(g.regNo, g._count.id);
          if (g._count.id >= 3) repeatOffenders += 1;
        }
      }
    } else {
      for (const g of regNoGroupedRange) {
        repeatCounts.set(g.regNo, g._count.id);
        if (g._count.id >= 3) repeatOffenders += 1;
      }
    }

    const enriched = boundedEntries.map((e) => ({
      id: e.id,
      regNo: e.regNo,
      studentName: e.studentName,
      department: e.department,
      yearOfStudy: e.yearOfStudy,
      timestamp: e.timestamp.toISOString(),
      dateKey: e.dateKey,
      minutesLate: e.minutesLate,
      entryReason: e.entryReason,
      recordedBy: e.recordedBy,
      repeatCount: repeatCounts.get(e.regNo) || 1,
    }));

    if (filters.sort === "repeats") {
      enriched.sort(
        (a, b) =>
          b.repeatCount - a.repeatCount ||
          new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
      );
    }

    const totalEntries = agg._count.id;
    const avgMinutesLate =
      totalEntries > 0 && agg._avg.minutesLate !== null
        ? Math.round(agg._avg.minutesLate)
        : 0;

    const deptCounts: Record<string, number> = {};
    for (const item of deptGrouped) {
      deptCounts[item.department] = item._count.id;
    }

    return {
      entries: enriched,
      kpis: {
        totalEntries,
        repeatOffenders,
        avgMinutesLate,
      },
      deptCounts,
      truncated,
    };
  },

  async updateEntry(
    actor: AuthUser,
    input: {
      id: string;
      studentName?: string;
      department?: string;
      yearOfStudy?: number;
      minutesLate?: number;
    }
  ) {
    if (actor.role !== "SUPER_ADMIN") {
      throw new ServiceError("Forbidden", 403);
    }
    const tenantId = requireTenantId(actor);
    const db = getTenantDb(tenantId);
    if (!input.id) throw new ServiceError("Entry id is required", 400);

    const config = await getTenantConfigCached(tenantId, { bypassCache: true });

    const data: {
      studentName?: string;
      department?: string;
      yearOfStudy?: number;
      minutesLate?: number;
    } = {};

    if (typeof input.studentName === "string") {
      const cleaned = sanitizeCsvUnsafeText(input.studentName).toUpperCase();
      if (!cleaned) {
        throw new ServiceError("Student name cannot be empty", 400);
      }
      data.studentName = cleaned;
    }
    if (typeof input.department === "string") {
      const cleaned = sanitizeCsvUnsafeText(input.department).toUpperCase();
      if (!cleaned) {
        throw new ServiceError("Department cannot be empty", 400);
      }
      if (config && !Object.values(config.deptMap).includes(cleaned) && !cleaned.startsWith("DEPT-")) {
        throw new ServiceError(`Unknown department '${cleaned}'`, 400);
      }
      data.department = cleaned;
    }
    if (input.yearOfStudy !== undefined) {
      if (
        !Number.isInteger(input.yearOfStudy) ||
        input.yearOfStudy < 1 ||
        input.yearOfStudy > 5
      ) {
        throw new ServiceError("Year of study must be between 1 and 5", 400);
      }
      data.yearOfStudy = input.yearOfStudy;
    }
    if (input.minutesLate !== undefined) {
      if (
        !Number.isFinite(input.minutesLate) ||
        input.minutesLate < 0 ||
        input.minutesLate > 1440
      ) {
        throw new ServiceError("Minutes late must be between 0 and 1440", 400);
      }
      data.minutesLate = Math.round(input.minutesLate);
    }

    if (Object.keys(data).length === 0) {
      throw new ServiceError("At least one valid field is required", 400);
    }

    try {
      const updated = await db.$transaction(async (tx) => {
        const existing = await tx.lateEntry.findFirst({
          where: { id: input.id },
        });
        if (!existing) throw new ServiceError("Late entry not found", 404);

        const row = await tx.lateEntry.update({
          where: { id: input.id },
          data,
        });
        await tx.auditLog.create({
          data: {
            tenantId,
            actorUsername: actor.username,
            action: "EDIT_LATE_ENTRY",
            targetType: "LateEntry",
            targetId: row.id,
            details: JSON.parse(
              JSON.stringify({
                summary: `Edited late entry for ${row.regNo} (${row.studentName}) on ${row.dateKey}`,
                before: {
                  studentName: existing.studentName,
                  department: existing.department,
                  yearOfStudy: existing.yearOfStudy,
                  minutesLate: existing.minutesLate,
                },
                ...data,
              })
            ),
          },
        });
        return row;
      });

      return {
        id: updated.id,
        regNo: updated.regNo,
        studentName: updated.studentName,
        department: updated.department,
        yearOfStudy: updated.yearOfStudy,
        timestamp: updated.timestamp.toISOString(),
        dateKey: updated.dateKey,
        minutesLate: updated.minutesLate,
        entryReason: updated.entryReason,
        recordedBy: updated.recordedBy,
      };
    } catch (err) {
      mapPrismaError(err, { notFound: "Late entry not found" });
    }
  },

  async deleteEntry(actor: AuthUser, id: string) {
    if (actor.role !== "SUPER_ADMIN" && actor.role !== "DEAN") {
      throw new ServiceError("Forbidden", 403);
    }
    const tenantId = requireTenantId(actor);
    const db = getTenantDb(tenantId);
    if (!id) throw new ServiceError("Entry id is required", 400);

    try {
      await db.$transaction(async (tx) => {
        const existing = await tx.lateEntry.findFirst({ where: { id } });
        if (!existing) throw new ServiceError("Late entry not found", 404);

        const deleted = await tx.lateEntry.delete({ where: { id } });
        await tx.auditLog.create({
          data: {
            tenantId,
            actorUsername: actor.username,
            action: "DELETE_LATE_ENTRY",
            targetType: "LateEntry",
            targetId: id,
            details: {
              summary: `Deleted late entry for ${deleted.regNo} (${deleted.studentName}) on ${deleted.dateKey}`,
              regNo: deleted.regNo,
              studentName: deleted.studentName,
              department: deleted.department,
              yearOfStudy: deleted.yearOfStudy,
              minutesLate: deleted.minutesLate,
              entryReason: deleted.entryReason,
              timestamp: deleted.timestamp.toISOString(),
              recordedBy: deleted.recordedBy,
              dateKey: deleted.dateKey,
            },
          },
        });
      });

      return { ok: true };
    } catch (err) {
      mapPrismaError(err, { notFound: "Late entry not found" });
    }
  },
};
