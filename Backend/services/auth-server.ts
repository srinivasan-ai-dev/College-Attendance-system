import { createMicroservice } from "../shared/httpServer";
import { authService } from "./auth.service";

const PORT = Number(process.env.AUTH_SERVICE_PORT || 4001);
const app = createMicroservice("auth-service", PORT);

app.route("POST", "/login", "PUBLIC", async ({ body }) => {
  const username = typeof body.username === "string" ? body.username : "";
  const password = typeof body.password === "string" ? body.password : "";
  const tenantSlug =
    typeof body.tenantSlug === "string" ? body.tenantSlug : undefined;
  return {
    status: 200,
    data: await authService.authenticate(username, password, tenantSlug),
  };
});

app.start(PORT);
