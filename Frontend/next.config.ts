import fs from "node:fs";
import path from "node:path";
import type { NextConfig } from "next";

// Ensure root .env is loaded for Server Components and Edge Middleware when running from Frontend/
for (const candidate of [
  path.resolve(process.cwd(), ".env"),
  path.resolve(process.cwd(), "../.env"),
]) {
  try {
    if (fs.existsSync(candidate)) {
      process.loadEnvFile?.(candidate);
      break;
    }
  } catch {
    // Ignore if already loaded or unavailable (e.g., Vercel)
  }
}

const nextConfig: NextConfig = {
  experimental: {
    externalDir: true,
  },
};

export default nextConfig;
