import { NextRequest, NextResponse } from "next/server";
import { AUTH_COOKIE_NAME } from "@backend/shared/authMiddleware";
import { ServiceError } from "@backend/shared/httpServer";
import { authService } from "@backend/services/auth.service";
import { SERVICE_URLS } from "@/lib/gateway";

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const username = typeof body.username === "string" ? body.username : "";
    const password = typeof body.password === "string" ? body.password : "";

    let result: { token: string; user: unknown; redirectTo: string };

    try {
      const upstream = await fetch(`${SERVICE_URLS.auth}/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
        cache: "no-store",
        signal: AbortSignal.timeout(5000),
      });
      const data = await upstream.json();
      if (!upstream.ok) {
        return NextResponse.json(data, { status: upstream.status });
      }
      result = data;
    } catch {
      result = await authService.authenticate(username, password);
    }

    const response = NextResponse.json({
      user: result.user,
      redirectTo: result.redirectTo,
    });

    response.cookies.set(AUTH_COOKIE_NAME, result.token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "strict",
      path: "/",
      maxAge: 60 * 60 * 24 * 7,
    });

    return response;
  } catch (err) {
    if (err instanceof ServiceError) {
      return NextResponse.json(
        { error: err.message },
        { status: err.statusCode }
      );
    }
    return NextResponse.json(
      { error: "Authentication failed" },
      { status: 500 }
    );
  }
}
