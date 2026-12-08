import { NextRequest } from "next/server";
import { scannerService } from "@backend/services/scanner.service";
import { callService, requireApiAuth } from "@/lib/gateway";

export async function GET(request: NextRequest) {
  const auth = await requireApiAuth(request, ["SECURITY", "SUPER_ADMIN"]);
  if ("error" in auth) return auth.error;

  return callService(
    {
      service: "scanner",
      path: "/cache",
      method: "GET",
      user: auth.user,
      token: auth.token,
    },
    async () => ({
      status: 200,
      data: await scannerService.getStudentCache(auth.user.tenantId!),
    })
  );
}
