import { NextResponse } from "next/server";
import { prisma } from "@db/client";

let cachedHealth: { ok: boolean; checkedAt: number } | null = null;

export async function GET() {
  const now = Date.now();
  if (cachedHealth && now - cachedHealth.checkedAt < 5_000) {
    return NextResponse.json(
      {
        status: cachedHealth.ok ? "ok" : "degraded",
        timestamp: new Date(cachedHealth.checkedAt).toISOString(),
      },
      {
        status: cachedHealth.ok ? 200 : 503,
        headers: { "Cache-Control": "no-store" },
      }
    );
  }

  try {
    await prisma.$queryRaw`SELECT 1`;
    cachedHealth = { ok: true, checkedAt: now };
    return NextResponse.json(
      { status: "ok", timestamp: new Date(now).toISOString() },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch {
    cachedHealth = { ok: false, checkedAt: now };
    return NextResponse.json(
      { status: "degraded", timestamp: new Date(now).toISOString() },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
}
