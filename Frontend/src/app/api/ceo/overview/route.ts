import { NextRequest } from "next/server";
import { ceoService } from "@backend/services/ceo.service";
import { callService, requireApiAuth } from "@/lib/gateway";

export async function GET(request: NextRequest) {
  const auth = await requireApiAuth(request, ["CEO"]);
  if ("error" in auth) return auth.error;

  return callService(
    {
      service: "ceo",
      path: "/overview",
      method: "GET",
      user: auth.user,
      token: auth.token,
    },
    async () => ({
      status: 200,
      data: await ceoService.getPlatformOverview(),
    })
  );
}
