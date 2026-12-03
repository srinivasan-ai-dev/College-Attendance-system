import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import {
  AUTH_COOKIE_NAME,
  getHomeRouteForRole,
  verifyAuthToken,
} from "@backend/shared/authMiddleware";

export default async function HomePage() {
  const cookieStore = await cookies();
  const token = cookieStore.get(AUTH_COOKIE_NAME)?.value;

  if (token) {
    const user = await verifyAuthToken(token);
    if (user) {
      redirect(getHomeRouteForRole(user.role));
    }
  }

  redirect("/login");
}
