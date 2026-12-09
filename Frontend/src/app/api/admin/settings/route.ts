import { NextRequest } from "next/server";
import { adminService } from "@backend/services/admin.service";
import { callService, parseJsonObject, requireApiAuth } from "@/lib/gateway";

export async function PUT(request: NextRequest) {
  const auth = await requireApiAuth(request, ["SUPER_ADMIN"]);
  if ("error" in auth) return auth.error;

  const parsed = await parseJsonObject(request);
  if ("error" in parsed) return parsed.error;
  const body = parsed.body;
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
            collegeName:
              typeof body.collegeName === "string" ? body.collegeName : undefined,
            cutoffTime:
              typeof body.cutoffTime === "string" ? body.cutoffTime : undefined,
            deptMapJson: body.deptMapJson as Record<string, string> | undefined,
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
