import { createMicroservice } from "../shared/httpServer";
import { OfflineSyncInput, scannerService } from "./scanner.service";

const PORT = Number(process.env.SCANNER_SERVICE_PORT || 4002);
const app = createMicroservice("scanner-service", PORT);

app.route("GET", "/cache", ["SECURITY", "SUPER_ADMIN"], async ({ user }) => ({
  status: 200,
  data: await scannerService.getStudentCache(user!.tenantId!),
}));

app.route(
  "POST",
  "/entries",
  ["SECURITY", "SUPER_ADMIN"],
  async ({ body, user }) => {
    const regNo = typeof body.regNo === "string" ? body.regNo : "";
    const timestamp =
      typeof body.timestamp === "string" ? body.timestamp : undefined;
    const entryReason =
      typeof body.entryReason === "string" ? body.entryReason : undefined;
    const entry = await scannerService.recordLateEntry(
      user!.tenantId!,
      regNo,
      user!.username,
      timestamp,
      entryReason
    );
    return { status: 201, data: { entry } };
  }
);

app.route(
  "POST",
  "/sync",
  ["SECURITY", "SUPER_ADMIN"],
  async ({ body, user }) => {
    const entries = Array.isArray(body.entries)
      ? (body.entries as OfflineSyncInput[])
      : [];
    const data = await scannerService.syncOfflineEntries(
      user!.tenantId!,
      entries,
      user!.username
    );
    return { status: 200, data };
  }
);

app.route(
  "PATCH",
  "/entries/reason",
  ["SECURITY", "SUPER_ADMIN"],
  async ({ body, user }) => {
    const entry = await scannerService.updateEntryReason(
      user!.tenantId!,
      user!.username,
      {
        id: typeof body.id === "string" ? body.id : undefined,
        regNo: typeof body.regNo === "string" ? body.regNo : undefined,
        dateKey: typeof body.dateKey === "string" ? body.dateKey : undefined,
        entryReason:
          typeof body.entryReason === "string" ? body.entryReason : "",
      }
    );
    return { status: 200, data: { entry } };
  }
);

app.start(PORT);
