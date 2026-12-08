import { NextRequest } from "next/server";
import { adminService } from "@backend/services/admin.service";
import { callService, requireApiAuth } from "@/lib/gateway";

export async function PUT(request: NextRequest) {
  const auth = await requireApiAuth(request, ["SUPER_ADMIN"]);
  if ("error" in auth) return auth.error;

  const body = await request.json();
  return callService(
    {
      service: "admin",
      path: "/settings",
      method: "PUT",
      user: auth.user,
      token: auth.token,
      body,
    },
    async () => ({
      status: 200,
      data: {
        config: await adminService.updateSettings(
          auth.user.tenantId!,
          auth.user.username,
          {
            collegeName: body.collegeName,
            cutoffTime: body.cutoffTime,
            deptMapJson: body.deptMapJson,
          }
        ),
      },
    })
  );
}

export async function DELETE(request: NextRequest) {
  const auth = await requireApiAuth(request, ["SUPER_ADMIN"]);
  if ("error" in auth) return auth.error;

  return callService(
    {
      service: "admin",
      path: "/settings",
      method: "DELETE",
      user: auth.user,
      token: auth.token,
    },
    async () => ({
      status: 200,
      data: await adminService.purgeOldRecords(
        auth.user.tenantId!,
        auth.user.username
      ),
    })
  );
}
