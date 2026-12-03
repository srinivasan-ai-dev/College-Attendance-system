import { createMicroservice } from "../shared/httpServer";
import { analyticsService } from "./analytics.service";

const PORT = Number(process.env.ANALYTICS_SERVICE_PORT || 4003);
const app = createMicroservice("analytics-service", PORT);

app.route(
  "GET",
  "/report",
  ["SECURITY", "STAFF", "DEAN", "SUPER_ADMIN"],
  async ({ query, user }) => ({
    status: 200,
    data: await analyticsService.getAttendanceReport(user!, {
      range: query.get("range") || "today",
      year: query.get("year") || "all",
      department: query.get("department") || undefined,
      search: query.get("search") || "",
      sort: query.get("sort") || "recent",
      unregisteredOnly: query.get("unregistered") === "true",
    }),
  })
);

app.route("PATCH", "/entries", ["DEAN", "SUPER_ADMIN"], async ({ body, user }) => {
  const entry = await analyticsService.updateEntry(user!, {
    id: typeof body.id === "string" ? body.id : "",
    studentName:
      typeof body.studentName === "string" ? body.studentName : undefined,
    department:
      typeof body.department === "string" ? body.department : undefined,
    yearOfStudy:
      typeof body.yearOfStudy === "number" ? body.yearOfStudy : undefined,
    minutesLate:
      typeof body.minutesLate === "number" ? body.minutesLate : undefined,
  });
  return { status: 200, data: { entry } };
});

app.route("DELETE", "/entries", ["DEAN", "SUPER_ADMIN"], async ({ query, user }) => {
  const id = query.get("id") || "";
  const data = await analyticsService.deleteEntry(user!, id);
  return { status: 200, data };
});

app.start(PORT);
