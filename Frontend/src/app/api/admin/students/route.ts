import { NextRequest } from "next/server";
import { adminService } from "@backend/services/admin.service";
import { callService, requireApiAuth } from "@/lib/gateway";

export async function POST(request: NextRequest) {
  const auth = await requireApiAuth(request, ["SUPER_ADMIN"]);
  if ("error" in auth) return auth.error;

  const body = await request.json();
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
        body.students || [],
        auth.user.username
      ),
    })
  );
}
