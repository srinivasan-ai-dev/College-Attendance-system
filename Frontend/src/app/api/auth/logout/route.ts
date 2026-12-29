import { NextRequest, NextResponse } from "next/server";
import {
  AUTH_COOKIE_NAME,
  verifyAuthToken,
} from "@backend/shared/authMiddleware";
import { authService } from "@backend/services/auth.service";
import { callService } from "@/lib/gateway";

export async function POST(request: NextRequest) {
  const token = request.cookies.get(AUTH_COOKIE_NAME)?.value;
  if (token) {
    const user = await verifyAuthToken(token);
    if (user?.sessionId) {
      await callService(
        {
          service: "auth",
          path: "/logout",
          method: "POST",
          user,
          token,
        },
        async () => {
          await authService.revokeCurrentSession(user.sessionId);
          return { status: 200, data: { ok: true } };
        }
      );
    }
  }

  const proto =
    request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ||
    request.nextUrl.protocol.replace(":", "");
  const isHttps = proto === "https";

  const response = NextResponse.json(
    { ok: true },
    { headers: { "Cache-Control": "no-store" } }
  );
  response.cookies.set(AUTH_COOKIE_NAME, "", {
    httpOnly: true,
    secure: isHttps,
    sameSite: "lax",
    path: "/",
    expires: new Date(0),
    maxAge: 0,
  });
  return response;
}
