import { spawn } from "node:child_process";

try {
  process.loadEnvFile?.();
} catch {
  // Ignore if .env does not exist
}

const processes = [
  { name: "auth-service", cmd: "npx", args: ["tsx", "Backend/services/auth-server.ts"] },
  { name: "scanner-service", cmd: "npx", args: ["tsx", "Backend/services/scanner-server.ts"] },
  { name: "analytics-service", cmd: "npx", args: ["tsx", "Backend/services/analytics-server.ts"] },
  { name: "admin-service", cmd: "npx", args: ["tsx", "Backend/services/admin-server.ts"] },
  { name: "ceo-service", cmd: "npx", args: ["tsx", "Backend/services/ceo-server.ts"] },
  { name: "frontend-turbopack", cmd: "npx", args: ["next", "dev", "Frontend", "--turbopack"] },
];

const children = processes.map(({ name, cmd, args }) => {
  const child = spawn(cmd, args, {
    stdio: "inherit",
    shell: true,
    env: process.env,
  });
  child.on("exit", (code) => {
    if (code !== null && code !== 0) {
      console.error(`[${name}] exited with code ${code}`);
    }
  });
  return child;
});

function shutdown() {
  for (const child of children) child.kill();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
