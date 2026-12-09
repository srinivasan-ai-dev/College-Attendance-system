import { NextRequest } from "next/server";
import { authService } from "@backend/services/auth.service";
import { callService, parseJsonObject, requireApiAuth } from "@/lib/gateway";

export async function POST(request: NextRequest) {
  const auth = await requireApiAuth(request, [
    "CEO",
    "SECURITY",
    "STAFF",
    "DEAN",
    "SUPER_ADMIN",
  ]);
  if ("error" in auth) return auth.error;

  const parsed = await parseJsonObject(request, 16 * 1024);
  if ("error" in parsed) return parsed.error;
  const body = parsed.body;

  return callService(
    {
      service: "auth",
      path: "/password",
      method: "POST",
      user: auth.user,
      token: auth.token,
      body,
    },
    async () => ({
      status: 200,
      data: await authService.changeOwnPassword(
        auth.user.userId,
        auth.user.sessionId,
        auth.user.role,
        typeof body.currentPassword === "string" ? body.currentPassword : "",
        typeof body.newPassword === "string" ? body.newPassword : ""
      ),
    })
  );
}
