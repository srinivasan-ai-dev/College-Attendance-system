import { NextRequest } from "next/server";
import { adminService } from "@backend/services/admin.service";
import { callService, requireApiAuth } from "@/lib/gateway";

export async function GET(request: NextRequest) {
  const auth = await requireApiAuth(request, ["SUPER_ADMIN"]);
  if ("error" in auth) return auth.error;

  return callService(
    {
      service: "admin",
      path: "/sessions",
      method: "GET",
      user: auth.user,
      token: auth.token,
    },
    async () => ({
      status: 200,
      data: {
        sessions: await adminService.listActiveSessions(
          auth.user.tenantId!,
          auth.user.sessionId
        ),
      },
    })
  );
}

export async function DELETE(request: NextRequest) {
  const auth = await requireApiAuth(request, ["SUPER_ADMIN"]);
  if ("error" in auth) return auth.error;

  const id = request.nextUrl.searchParams.get("id") || "";
  return callService(
    {
      service: "admin",
      path: `/sessions?id=${encodeURIComponent(id)}`,
      method: "DELETE",
      user: auth.user,
      token: auth.token,
    },
    async () => ({
      status: 200,
      data: await adminService.revokeSession(
        auth.user.tenantId!,
        auth.user.username,
        id
      ),
    })
  );
}

export async function POST(request: NextRequest) {
  const auth = await requireApiAuth(request, ["SUPER_ADMIN"]);
  if ("error" in auth) return auth.error;

  return callService(
    {
      service: "admin",
      path: "/sessions/revoke-all",
      method: "POST",
      user: auth.user,
      token: auth.token,
    },
    async () => ({
      status: 200,
      data: await adminService.revokeAllOtherSessions(
        auth.user.tenantId!,
        auth.user.username,
        auth.user.sessionId
      ),
    })
  );
}
