import { NextRequest } from "next/server";
import { analyticsService } from "@backend/services/analytics.service";
import { scannerService } from "@backend/services/scanner.service";
import { callService, requireApiAuth } from "@/lib/gateway";

export async function GET(request: NextRequest) {
  const auth = await requireApiAuth(request, [
    "SECURITY",
    "STAFF",
    "DEAN",
    "SUPER_ADMIN",
  ]);
  if ("error" in auth) return auth.error;

  const sp = request.nextUrl.searchParams;
  const query = sp.toString();

  return callService(
    {
      service: "analytics",
      path: `/report${query ? `?${query}` : ""}`,
      method: "GET",
      user: auth.user,
      token: auth.token,
    },
    async () => ({
      status: 200,
      data: await analyticsService.getAttendanceReport(auth.user, {
        range: sp.get("range") || "today",
        year: sp.get("year") || "all",
        department: sp.get("department") || undefined,
        search: sp.get("search") || "",
        sort: sp.get("sort") || "recent",
        unregisteredOnly: sp.get("unregistered") === "true",
      }),
    })
  );
}

export async function POST(request: NextRequest) {
  const auth = await requireApiAuth(request, ["SECURITY", "SUPER_ADMIN"]);
  if ("error" in auth) return auth.error;

  const body = await request.json();
  return callService(
    {
      service: "scanner",
      path: "/entries",
      method: "POST",
      user: auth.user,
      token: auth.token,
      body,
    },
    async () => ({
      status: 201,
      data: {
        entry: await scannerService.recordLateEntry(
          typeof body.regNo === "string" ? body.regNo : "",
          auth.user.username,
          typeof body.timestamp === "string" ? body.timestamp : undefined
        ),
      },
    })
  );
}

/**
 * Only SUPER_ADMIN can edit LateEntry records via /api/admin/db; kept strict here too.
 */
export async function PATCH(request: NextRequest) {
  const auth = await requireApiAuth(request, ["SUPER_ADMIN"]);
  if ("error" in auth) return auth.error;

  const body = await request.json();
  return callService(
    {
      service: "analytics",
      path: "/entries",
      method: "PATCH",
      user: auth.user,
      token: auth.token,
      body,
    },
    async () => ({
      status: 200,
      data: {
        entry: await analyticsService.updateEntry(auth.user, {
          id: typeof body.id === "string" ? body.id : "",
          studentName:
            typeof body.studentName === "string" ? body.studentName : undefined,
          department:
            typeof body.department === "string" ? body.department : undefined,
          yearOfStudy:
            typeof body.yearOfStudy === "number" ? body.yearOfStudy : undefined,
          minutesLate:
            typeof body.minutesLate === "number" ? body.minutesLate : undefined,
        }),
      },
    })
  );
}

/**
 * Only DEAN and SUPER_ADMIN can delete LateEntry records.
 */
export async function DELETE(request: NextRequest) {
  const auth = await requireApiAuth(request, ["DEAN", "SUPER_ADMIN"]);
  if ("error" in auth) return auth.error;

  const id = request.nextUrl.searchParams.get("id") || "";
  return callService(
    {
      service: "analytics",
      path: `/entries?id=${encodeURIComponent(id)}`,
      method: "DELETE",
      user: auth.user,
      token: auth.token,
    },
    async () => ({
      status: 200,
      data: await analyticsService.deleteEntry(auth.user, id),
    })
  );
}
