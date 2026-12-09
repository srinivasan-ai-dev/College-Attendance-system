import { NextRequest } from "next/server";
import { authService } from "@backend/services/auth.service";
import { callService, requireApiAuth } from "@/lib/gateway";

export async function GET(request: NextRequest) {
  const auth = await requireApiAuth(request, ["CEO"]);
  if ("error" in auth) return auth.error;

  return callService(
    {
      service: "ceo",
      path: "/sessions",
      method: "GET",
      user: auth.user,
      token: auth.token,
    },
    async () => ({
      status: 200,
      data: {
        sessions: await authService.listOwnSessions(
          auth.user.userId,
          auth.user.sessionId
        ),
      },
    })
  );
}

export async function DELETE(request: NextRequest) {
  const auth = await requireApiAuth(request, ["CEO"]);
  if ("error" in auth) return auth.error;

  const id = request.nextUrl.searchParams.get("id") || "";
  return callService(
    {
      service: "ceo",
      path: `/sessions?id=${encodeURIComponent(id)}`,
      method: "DELETE",
      user: auth.user,
      token: auth.token,
    },
    async () => ({
      status: 200,
      data: await authService.revokeOwnSession(auth.user.userId, id),
    })
  );
}
