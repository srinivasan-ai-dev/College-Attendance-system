import { NextResponse } from "next/server";
import { prisma } from "@db/client";
import { SERVICE_URLS } from "@/lib/gateway";

async function ping(url: string) {
  try {
    const res = await fetch(`${url}/health`, {
      cache: "no-store",
      signal: AbortSignal.timeout(1000),
    });
    return res.ok ? "up" : "error";
  } catch {
    return "in-process";
  }
}

export async function GET() {
  try {
    await prisma.$queryRaw`SELECT 1`;
    const [auth, scanner, analytics, admin] = await Promise.all([
      ping(SERVICE_URLS.auth),
      ping(SERVICE_URLS.scanner),
      ping(SERVICE_URLS.analytics),
      ping(SERVICE_URLS.admin),
    ]);

    return NextResponse.json({
      status: "ok",
      database: "connected",
      microservices: { auth, scanner, analytics, admin },
      timestamp: new Date().toISOString(),
    });
  } catch {
    return NextResponse.json(
      { status: "degraded", database: "disconnected" },
      { status: 503 }
    );
  }
}
