import bcrypt from "bcryptjs";
import { prisma } from "../../Database/client";
import {
  getHomeRouteForRole,
  signAuthToken,
  UserRole,
} from "../shared/authMiddleware";
import { ServiceError } from "../shared/httpServer";

export const authService = {
  async authenticate(usernameRaw: string, password: string) {
    const username = usernameRaw.trim();
    if (!username || !password) {
      throw new ServiceError("Username and password are required", 400);
    }

    const user = await prisma.user.findUnique({ where: { username } });
    if (!user) {
      throw new ServiceError("Invalid username or password", 401);
    }

    const isValid = await bcrypt.compare(password, user.passwordHash);
    if (!isValid) {
      throw new ServiceError("Invalid username or password", 401);
    }

    const role = user.role as UserRole;
    const token = await signAuthToken({
      userId: user.id,
      username: user.username,
      role,
      department: user.department,
    });

    return {
      token,
      user: {
        id: user.id,
        username: user.username,
        role,
        department: user.department,
      },
      redirectTo: getHomeRouteForRole(role),
    };
  },
};
