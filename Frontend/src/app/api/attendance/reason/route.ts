import { NextRequest } from "next/server";
import { scannerService } from "@backend/services/scanner.service";
import { callService, parseJsonObject, requireApiAuth } from "@/lib/gateway";

export async function PATCH(request: NextRequest) {
  const auth = await requireApiAuth(request, ["SECURITY", "SUPER_ADMIN"]);
  if ("error" in auth) return auth.error;

  const parsed = await parseJsonObject(request, 16 * 1024);
  if ("error" in parsed) return parsed.error;
  const body = parsed.body;

  return callService(
    {
      service: "scanner",
      path: "/entries/reason",
      method: "PATCH",
      user: auth.user,
      token: auth.token,
      body,
    },
    async () => ({
      status: 200,
      data: {
        entry: await scannerService.updateEntryReason(
          auth.user.tenantId!,
          auth.user.username,
          {
            id: typeof body.id === "string" ? body.id : undefined,
            regNo: typeof body.regNo === "string" ? body.regNo : undefined,
            dateKey:
              typeof body.dateKey === "string" ? body.dateKey : undefined,
            entryReason:
              typeof body.entryReason === "string" ? body.entryReason : "",
          }
        ),
      },
    })
  );
}
