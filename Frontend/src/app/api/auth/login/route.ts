import { NextRequest, NextResponse } from "next/server";
import { AUTH_COOKIE_NAME } from "@backend/shared/authMiddleware";
import { ServiceError } from "@backend/shared/httpServer";
import {
  checkLoginRateLimit,
  clearLoginRateLimit,
  recordFailedLogin,
} from "@backend/shared/rateLimit";
import { authService } from "@backend/services/auth.service";
import {
  extractClientIp,
  parseJsonObject,
  SERVICE_URLS,
} from "@/lib/gateway";

export async function POST(request: NextRequest) {
  const ip = extractClientIp(request);
  const userAgent = request.headers.get("user-agent") || "";

  const parsed = await parseJsonObject(request, 16 * 1024);
  if ("error" in parsed) return parsed.error;
  const body = parsed.body;

  try {
    const username = typeof body.username === "string" ? body.username : "";
    const password = typeof body.password === "string" ? body.password : "";
    const tenantSlug =
      typeof body.tenantSlug === "string" ? body.tenantSlug : "";

    const rawSlug = tenantSlug.trim().toLowerCase();
    const normalizedSlug =
      rawSlug === "ceo" ? "platform" : rawSlug || "auto";
    const acctKey = `${normalizedSlug}:${username.trim().toLowerCase()}`;

    const rate = await checkLoginRateLimit(ip, acctKey);
    if (!rate.allowed) {
      return NextResponse.json(
        {
          error: `Too many failed login attempts. Try again in ${Math.ceil(
            rate.retryAfterSeconds / 60
          )} minute(s).`,
        },
        {
          status: 429,
          headers: {
            "Retry-After": String(rate.retryAfterSeconds),
            "Cache-Control": "no-store",
          },
        }
      );
    }

    let result: {
      token: string;
      maxAgeSeconds?: number;
      user: unknown;
      redirectTo: string;
    };

    const useExternalAuth =
      Boolean(SERVICE_URLS.auth) || process.env.USE_MICROSERVICES === "true";

    if (useExternalAuth) {
      const authUrl = SERVICE_URLS.auth || "http://127.0.0.1:4001";
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (process.env.INTERNAL_SERVICE_SECRET) {
        headers["x-internal-gateway-secret"] =
          process.env.INTERNAL_SERVICE_SECRET;
      }

      try {
        const upstream = await fetch(`${authUrl}/login`, {
          method: "POST",
          headers,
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
          if (
            upstream.status === 401 ||
            upstream.status === 403 ||
            upstream.status === 400
          ) {
            await recordFailedLogin(ip, acctKey);
          }
          return NextResponse.json(data, {
            status: upstream.status,
            headers: { "Cache-Control": "no-store" },
          });
        }
        result = data;
      } catch {
        try {
          result = await authService.authenticate(
            username,
            password,
            tenantSlug,
            { userAgent, ipAddress: ip }
          );
        } catch (err) {
          if (
            err instanceof ServiceError &&
            (err.statusCode === 401 ||
              err.statusCode === 403 ||
              err.statusCode === 400)
          ) {
            await recordFailedLogin(ip, acctKey);
          }
          throw err;
        }
      }
    } else {
      try {
        result = await authService.authenticate(username, password, tenantSlug, {
          userAgent,
          ipAddress: ip,
        });
      } catch (err) {
        if (
          err instanceof ServiceError &&
          (err.statusCode === 401 ||
            err.statusCode === 403 ||
            err.statusCode === 400)
        ) {
          await recordFailedLogin(ip, acctKey);
        }
        throw err;
      }
    }

    await clearLoginRateLimit(ip, acctKey);

    const isHttps =
      process.env.NODE_ENV === "production" ||
      request.nextUrl.protocol === "https:" ||
      request.headers.get("x-forwarded-proto") === "https";

    const response = NextResponse.json(
      {
        user: result.user,
        redirectTo: result.redirectTo,
      },
      { headers: { "Cache-Control": "no-store, private" } }
    );

    response.cookies.set(AUTH_COOKIE_NAME, result.token, {
      httpOnly: true,
      secure: isHttps,
      sameSite: "lax",
      path: "/",
      maxAge: result.maxAgeSeconds ?? 60 * 60 * 24 * 30,
    });

    return response;
  } catch (err) {
    if (err instanceof ServiceError) {
      return NextResponse.json(
        { error: err.message },
        { status: err.statusCode, headers: { "Cache-Control": "no-store" } }
      );
    }
    return NextResponse.json(
      { error: "Authentication failed" },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
