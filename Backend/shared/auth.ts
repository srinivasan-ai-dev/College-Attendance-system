export {
  AUTH_COOKIE_NAME,
  type AuthUser as JWTPayload,
  type UserRole,
  getHomeRouteForRole,
  signAuthToken,
  verifyAuthToken,
} from "./authMiddleware";
