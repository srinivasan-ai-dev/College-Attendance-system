import { NextRequest } from "next/server";
import { scannerService } from "@backend/services/scanner.service";
import { callService, requireApiAuth } from "@/lib/gateway";

export async function POST(request: NextRequest) {
  const auth = await requireApiAuth(request, ["SECURITY", "SUPER_ADMIN"]);
  if ("error" in auth) return auth.error;

  const body = await request.json();
  return callService(
    {
      service: "scanner",
      path: "/sync",
      method: "POST",
      user: auth.user,
      token: auth.token,
      body,
    },
    async () => ({
      status: 200,
      data: await scannerService.syncOfflineEntries(
        auth.user.tenantId!,
        body.entries || [],
        auth.user.username
      ),
    })
  );
}
