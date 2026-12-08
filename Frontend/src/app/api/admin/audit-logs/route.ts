import { NextRequest } from "next/server";
import { adminService } from "@backend/services/admin.service";
import { callService, requireApiAuth } from "@/lib/gateway";

export async function GET(request: NextRequest) {
  const auth = await requireApiAuth(request, ["SUPER_ADMIN"]);
  if ("error" in auth) return auth.error;

  return callService(
    {
      service: "admin",
      path: "/audit-logs",
      method: "GET",
      user: auth.user,
      token: auth.token,
    },
    async () => ({
      status: 200,
      data: { logs: await adminService.listAuditLogs(auth.user.tenantId!, 30) },
    })
  );
}
