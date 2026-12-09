import { NextRequest } from "next/server";
import { adminService } from "@backend/services/admin.service";
import { callService, parseJsonObject, requireApiAuth } from "@/lib/gateway";

export async function POST(request: NextRequest) {
  const auth = await requireApiAuth(request, ["SUPER_ADMIN"]);
  if ("error" in auth) return auth.error;

  const parsed = await parseJsonObject(request);
  if ("error" in parsed) return parsed.error;
  const body = parsed.body;
  return callService(
    {
      service: "admin",
      path: "/students/resolve",
      method: "POST",
      user: auth.user,
      token: auth.token,
      body,
    },
    async () => ({
      status: 200,
      data: await adminService.resolveUnregisteredStudent(
        auth.user.tenantId!,
        auth.user.username,
        {
          regNo: typeof body.regNo === "string" ? body.regNo : "",
          name: typeof body.name === "string" ? body.name : "",
          department:
            typeof body.department === "string" ? body.department : undefined,
        }
      ),
    })
  );
}
