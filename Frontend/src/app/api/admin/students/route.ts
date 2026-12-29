import { NextRequest, NextResponse } from "next/server";
import { adminService, StudentImportInput } from "@backend/services/admin.service";
import { callService, parseJsonObject, requireApiAuth } from "@/lib/gateway";

export const maxDuration = 30;

export async function POST(request: NextRequest) {
  const auth = await requireApiAuth(request, ["SUPER_ADMIN"]);
  if ("error" in auth) return auth.error;

  const parsed = await parseJsonObject(request);
  if ("error" in parsed) return parsed.error;
  const body = parsed.body;

  if (!Array.isArray(body.students)) {
    return NextResponse.json(
      { error: "Expected an array of students." },
      { status: 400 }
    );
  }

  return callService(
    {
      service: "admin",
      path: "/students",
      method: "POST",
      user: auth.user,
      token: auth.token,
      body,
    },
    async () => ({
      status: 200,
      data: await adminService.bulkImportStudents(
        auth.user.tenantId!,
        body.students as StudentImportInput[],
        auth.user.username
      ),
    })
  );
}
