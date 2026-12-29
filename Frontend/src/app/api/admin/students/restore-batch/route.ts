import { NextRequest } from "next/server";
import { adminService } from "@backend/services/admin.service";
import { callService, parseJsonObject, requireApiAuth } from "@/lib/gateway";

export const maxDuration = 30;

export async function POST(request: NextRequest) {
  const auth = await requireApiAuth(request, ["SUPER_ADMIN"]);
  if ("error" in auth) return auth.error;

  const parsed = await parseJsonObject(request);
  if ("error" in parsed) return parsed.error;
  const body = parsed.body;
  return callService(
    {
      service: "admin",
      path: "/students/restore-batch",
      method: "POST",
      user: auth.user,
      token: auth.token,
      body,
    },
    async () => ({
      status: 200,
      data: await adminService.restoreGraduatedBatch(
        auth.user.tenantId!,
        auth.user.username,
        typeof body.batchYear === "number" ? body.batchYear : Number(body.batchYear ?? NaN)
      ),
    })
  );
}
