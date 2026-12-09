import { NextRequest, NextResponse } from "next/server";
import { AUTH_COOKIE_NAME } from "@backend/shared/authMiddleware";
import { ServiceError } from "@backend/shared/httpServer";
import {
  checkLoginRateLimit,
  clearLoginRateLimit,
  recordFailedLogin,
} from "@backend/shared/rateLimit";
import { authService } from "@backend/services/auth.service";
import { SERVICE_URLS } from "@/lib/gateway";

export async function POST(request: NextRequest) {
  const ip =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip") ||
    "unknown";
  const userAgent = request.headers.get("user-agent") || "";

  try {
    const body = await request.json();
    const username = typeof body.username === "string" ? body.username : "";
    const password = typeof body.password === "string" ? body.password : "";
    const tenantSlug =
      typeof body.tenantSlug === "string" ? body.tenantSlug : "";

    const normalizedSlug = tenantSlug.trim().toLowerCase() || "auto";
    const rateKey = `${ip}:${normalizedSlug}:${username.trim().toLowerCase()}`;
    const rate = await checkLoginRateLimit(rateKey);
    if (!rate.allowed) {
      return NextResponse.json(
        {
          error: `Too many failed login attempts. Try again in ${Math.ceil(
            rate.retryAfterSeconds / 60
          )} minute(s).`,
        },
        {
          status: 429,
          headers: { "Retry-After": String(rate.retryAfterSeconds) },
        }
      );
    }

    let result: { token: string; user: unknown; redirectTo: string };

    try {
      const upstream = await fetch(`${SERVICE_URLS.auth}/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username,
          password,
          tenantSlug,
          userAgent,
          ipAddress: ip,
        }),
        cache: "no-store",
        signal: AbortSignal.timeout(5000),
      });
      const data = await upstream.json();
      if (!upstream.ok) {
        if (upstream.status === 401) await recordFailedLogin(rateKey);
        return NextResponse.json(data, { status: upstream.status });
      }
      result = data;
    } catch {
      try {
        result = await authService.authenticate(username, password, tenantSlug, {
          userAgent,
          ipAddress: ip,
        });
      } catch (err) {
        if (err instanceof ServiceError && err.statusCode === 401) {
          await recordFailedLogin(rateKey);
        }
        throw err;
      }
    }

    await clearLoginRateLimit(rateKey);

    const isHttps =
      request.nextUrl.protocol === "https:" ||
      request.headers.get("x-forwarded-proto") === "https";

    const response = NextResponse.json({
      user: result.user,
      redirectTo: result.redirectTo,
    });

    response.cookies.set(AUTH_COOKIE_NAME, result.token, {
      httpOnly: true,
      secure: isHttps,
      sameSite: "lax",
      path: "/",
      maxAge: 60 * 60 * 24 * 30,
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
