import { NextRequest, NextResponse } from "next/server";
import { OfflineSyncInput, scannerService } from "@backend/services/scanner.service";
import { callService, parseJsonObject, requireApiAuth } from "@/lib/gateway";

export async function POST(request: NextRequest) {
  const auth = await requireApiAuth(request, ["SECURITY", "SUPER_ADMIN"]);
  if ("error" in auth) return auth.error;

  const parsed = await parseJsonObject(request);
  if ("error" in parsed) return parsed.error;
  const body = parsed.body;

  if (!Array.isArray(body.entries)) {
    return NextResponse.json(
      { error: "entries must be an array" },
      { status: 400 }
    );
  }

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
        body.entries as OfflineSyncInput[],
        auth.user.username
      ),
    })
  );
}
