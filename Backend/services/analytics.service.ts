import { getTenantDb } from "../../Database/client";
import { getISTParts } from "../shared/auParser";
import type { AuthUser } from "../shared/authMiddleware";
import { ServiceError } from "../shared/httpServer";

export interface ReportFilters {
  range: string;
  year: string;
  department?: string;
  search: string;
  sort: string;
  unregisteredOnly?: boolean;
}

function getStartDateKey(range: string): string {
  const now = new Date();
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

    const startDateKey = getStartDateKey(filters.range);
    const todayDateKey = getISTParts().dateKey;

    const where: {
      dateKey: { gte: string } | string;
      department?: string;
      yearOfStudy?: number;
      studentName?: string;
    } = {
      dateKey: filters.range === "today" ? todayDateKey : { gte: startDateKey },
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
    } else if (user.role === "SECURITY") {
      where.dateKey = todayDateKey;
    }

    if (filters.year !== "all") {
      const parsedYear = parseInt(filters.year, 10);
      if (!Number.isNaN(parsedYear)) {
        where.yearOfStudy = parsedYear;
      }
    }

    if (filters.unregisteredOnly) {
      where.studentName = "UNREGISTERED";
    }

    const [rawEntries, allDeptEntries] = await Promise.all([
      db.lateEntry.findMany({
        where,
        orderBy: { timestamp: "desc" },
      }),
      user.role === "DEAN" || user.role === "SUPER_ADMIN"
        ? db.lateEntry.findMany({
            where: {
              dateKey:
                filters.range === "today"
                  ? todayDateKey
                  : { gte: startDateKey },
              ...(where.yearOfStudy ? { yearOfStudy: where.yearOfStudy } : {}),
            },
            select: { department: true },
          })
        : Promise.resolve([]),
    ]);

    const repeatCounts = new Map<string, number>();
    for (const entry of rawEntries) {
      repeatCounts.set(entry.regNo, (repeatCounts.get(entry.regNo) || 0) + 1);
    }

    let enriched = rawEntries.map((e) => ({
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

    const search = filters.search.trim().toLowerCase();
    if (search) {
      enriched = enriched.filter(
        (e) =>
          e.studentName.toLowerCase().includes(search) ||
          e.regNo.toLowerCase().includes(search)
      );
    }

    if (filters.sort === "repeats") {
      enriched.sort(
        (a, b) =>
          b.repeatCount - a.repeatCount ||
          new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
      );
    }

    const totalEntries = enriched.length;
    const repeatOffenderSet = new Set(
      enriched.filter((e) => e.repeatCount >= 3).map((e) => e.regNo)
    );
    const avgMinutesLate =
      totalEntries > 0
        ? Math.round(
            enriched.reduce((sum, e) => sum + e.minutesLate, 0) / totalEntries
          )
        : 0;

    const deptCounts: Record<string, number> = {};
    for (const item of allDeptEntries) {
      deptCounts[item.department] = (deptCounts[item.department] || 0) + 1;
    }

    return {
      entries: enriched,
      kpis: {
        totalEntries,
        repeatOffenders: repeatOffenderSet.size,
        avgMinutesLate,
      },
      deptCounts,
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
    const tenantId = requireTenantId(actor);
    const db = getTenantDb(tenantId);
    if (!input.id) throw new ServiceError("Entry id is required", 400);

    const existing = await db.lateEntry.findFirst({ where: { id: input.id } });
    if (!existing) throw new ServiceError("Late entry not found", 404);

    const data: {
      studentName?: string;
      department?: string;
      yearOfStudy?: number;
      minutesLate?: number;
    } = {};

    if (typeof input.studentName === "string" && input.studentName.trim()) {
      data.studentName = input.studentName.trim().toUpperCase();
    }
    if (typeof input.department === "string" && input.department.trim()) {
      data.department = input.department.trim().toUpperCase();
    }
    if (
      typeof input.yearOfStudy === "number" &&
      input.yearOfStudy >= 1 &&
      input.yearOfStudy <= 4
    ) {
      data.yearOfStudy = input.yearOfStudy;
    }
    if (typeof input.minutesLate === "number" && input.minutesLate >= 0) {
      data.minutesLate = Math.round(input.minutesLate);
    }

    const updated = await db.lateEntry.update({
      where: { id: input.id },
      data,
    });

    await db.auditLog
      .create({
        data: {
          tenantId,
          actorUsername: actor.username,
          action: "EDIT_LATE_ENTRY",
          targetType: "LateEntry",
          targetId: updated.id,
          details: JSON.parse(
            JSON.stringify({
              summary: `Edited late entry for ${updated.regNo} (${updated.studentName}) on ${updated.dateKey}`,
              ...data,
            })
          ),
        },
      })
      .catch(() => {});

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
  },

  async deleteEntry(actor: AuthUser, id: string) {
    const tenantId = requireTenantId(actor);
    const db = getTenantDb(tenantId);
    if (!id) throw new ServiceError("Entry id is required", 400);

    const existing = await db.lateEntry.findFirst({ where: { id } });
    if (!existing) throw new ServiceError("Late entry not found", 404);

    const deleted = await db.lateEntry.delete({ where: { id } });

    await db.auditLog
      .create({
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
            dateKey: deleted.dateKey,
          },
        },
      })
      .catch(() => {});

    return { ok: true };
  },
};
