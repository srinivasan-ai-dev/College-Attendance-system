import { prisma } from "../../Database/client";

interface RateEntry {
  count: number;
  resetAt: number;
}

const MAX_MEMORY_ENTRIES = 10_000;
const memoryStore = new Map<string, RateEntry>();

const LOGIN_WINDOW_SECONDS = 15 * 60;
const MAX_ACCOUNT_ATTEMPTS = 8;
const MAX_IP_ACCT_ATTEMPTS = 8;
// High campus NAT Wi-Fi burst ceiling across all college accounts (never cleared by single logins)
const MAX_IP_BURST_ATTEMPTS = 250;

function pruneMemoryStore(now: number): void {
  if (memoryStore.size < MAX_MEMORY_ENTRIES) return;
  for (const [k, v] of memoryStore.entries()) {
    if (v.resetAt <= now) {
      memoryStore.delete(k);
    }
  }
  while (memoryStore.size >= MAX_MEMORY_ENTRIES) {
    const oldest = memoryStore.keys().next().value;
    if (!oldest) break;
    memoryStore.delete(oldest);
  }
}

async function upstashCommand(args: Array<string | number>): Promise<unknown> {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) {
    throw new Error("Upstash unconfigured");
  }

  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(args),
    cache: "no-store",
    signal: AbortSignal.timeout(2000),
  });
  if (!res.ok) {
    throw new Error(`Upstash HTTP ${res.status}`);
  }
  const json = (await res.json()) as { result?: unknown; error?: string };
  if (json.error) {
    throw new Error(json.error);
  }
  return json.result ?? null;
}

function hasUpstash(): boolean {
  return Boolean(
    process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN
  );
}

export async function checkFixedWindowLimit(
  bucketKey: string,
  maxAttempts: number,
  windowSeconds: number
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  const redisKey = `rl:${bucketKey}`;

  if (hasUpstash()) {
    try {
      const countRaw = await upstashCommand(["GET", redisKey]);
      const count =
        typeof countRaw === "number"
          ? countRaw
          : typeof countRaw === "string"
          ? parseInt(countRaw, 10) || 0
          : 0;
      if (count >= maxAttempts) {
        const ttlRaw = await upstashCommand(["TTL", redisKey]);
        if (typeof ttlRaw === "number" && ttlRaw === -1) {
          // Repair key missing TTL so lockout is never permanent
          await upstashCommand(["EXPIRE", redisKey, windowSeconds]);
        }
        const retryAfterSeconds =
          typeof ttlRaw === "number" && ttlRaw > 0 ? ttlRaw : windowSeconds;
        return { allowed: false, retryAfterSeconds };
      }
      return { allowed: true, retryAfterSeconds: 0 };
    } catch {
      // Fall through to Postgres shared bucket below
    }
  }

  try {
    const now = Date.now();
    const row = await prisma.rateLimitBucket.findUnique({
      where: { bucketKey },
    });
    if (row && row.resetAt.getTime() > now && row.count >= maxAttempts) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(
          1,
          Math.ceil((row.resetAt.getTime() - now) / 1000)
        ),
      };
    }
  } catch {
    // Fall through to emergency memoryStore check below
  }

  const now = Date.now();
  const entry = memoryStore.get(bucketKey);
  if (!entry || entry.resetAt <= now) {
    return { allowed: true, retryAfterSeconds: 0 };
  }
  if (entry.count >= maxAttempts) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
    };
  }
  return { allowed: true, retryAfterSeconds: 0 };
}

export async function recordRateHit(
  bucketKey: string,
  windowSeconds: number
): Promise<number> {
  const redisKey = `rl:${bucketKey}`;

  if (hasUpstash()) {
    try {
      const countRaw = await upstashCommand(["INCR", redisKey]);
      const newCount = typeof countRaw === "number" ? countRaw : 1;
      // Set expiry atomically with NX semantics (or if first hit)
      if (newCount === 1) {
        await upstashCommand(["EXPIRE", redisKey, windowSeconds]);
      } else {
        const ttl = await upstashCommand(["TTL", redisKey]);
        if (typeof ttl === "number" && ttl === -1) {
          await upstashCommand(["EXPIRE", redisKey, windowSeconds]);
        }
      }
      return newCount;
    } catch {
      // Fall through to Postgres shared bucket
    }
  }

  try {
    const resetAt = new Date(Date.now() + windowSeconds * 1000);
    const rows = await prisma.$queryRaw<Array<{ count: number }>>`
      INSERT INTO "RateLimitBucket" ("bucketKey", "count", "resetAt")
      VALUES (${bucketKey}, 1, ${resetAt})
      ON CONFLICT ("bucketKey") DO UPDATE
      SET "count" = CASE
            WHEN "RateLimitBucket"."resetAt" <= NOW() THEN 1
            ELSE "RateLimitBucket"."count" + 1
          END,
          "resetAt" = CASE
            WHEN "RateLimitBucket"."resetAt" <= NOW() THEN EXCLUDED."resetAt"
            ELSE "RateLimitBucket"."resetAt"
          END
      RETURNING "count"
    `;
    if (Math.random() < 0.05) {
      void prisma.rateLimitBucket
        .deleteMany({ where: { resetAt: { lte: new Date() } } })
        .catch(() => {});
    }
    return Number(rows[0]?.count ?? 1);
  } catch {
    // Fall through to memoryStore below
  }

  const now = Date.now();
  pruneMemoryStore(now);
  const existing = memoryStore.get(bucketKey);
  if (!existing || existing.resetAt <= now) {
    memoryStore.set(bucketKey, {
      count: 1,
      resetAt: now + windowSeconds * 1000,
    });
    return 1;
  }
  existing.count += 1;
  return existing.count;
}

export async function clearRateLimit(bucketKey: string): Promise<void> {
  if (hasUpstash()) {
    try {
      await upstashCommand(["DEL", `rl:${bucketKey}`]);
    } catch {
      // Ignore
    }
  }
  await prisma.rateLimitBucket
    .deleteMany({ where: { bucketKey } })
    .catch(() => {});
  memoryStore.delete(bucketKey);
}

/**
 * Multi-bucket brute-force check:
 * 1) High per-IP anti-DDoS burst cap (safe for shared campus NAT Wi-Fi)
 * 2) Per-(IP + target account) lockout (8 attempts)
 * 3) Per-target-account global lockout (8 attempts)
 */
export async function checkLoginRateLimit(
  ip: string,
  accountKey: string
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  const [ipBurstCheck, ipAcctCheck, acctCheck] = await Promise.all([
    checkFixedWindowLimit(
      `login:ip:${ip}`,
      MAX_IP_BURST_ATTEMPTS,
      LOGIN_WINDOW_SECONDS
    ),
    checkFixedWindowLimit(
      `login:ip-acct:${ip}:${accountKey}`,
      MAX_IP_ACCT_ATTEMPTS,
      LOGIN_WINDOW_SECONDS
    ),
    checkFixedWindowLimit(
      `login:acct:${accountKey}`,
      MAX_ACCOUNT_ATTEMPTS,
      LOGIN_WINDOW_SECONDS
    ),
  ]);

  if (!ipBurstCheck.allowed) return ipBurstCheck;
  if (!ipAcctCheck.allowed) return ipAcctCheck;
  if (!acctCheck.allowed) return acctCheck;
  return { allowed: true, retryAfterSeconds: 0 };
}

export async function recordFailedLogin(
  ip: string,
  accountKey: string
): Promise<void> {
  await Promise.all([
    recordRateHit(`login:ip:${ip}`, LOGIN_WINDOW_SECONDS),
    recordRateHit(`login:ip-acct:${ip}:${accountKey}`, LOGIN_WINDOW_SECONDS),
    recordRateHit(`login:acct:${accountKey}`, LOGIN_WINDOW_SECONDS),
  ]);
}

export async function clearLoginRateLimit(
  ip: string,
  accountKey: string
): Promise<void> {
  // Never clear the shared IP burst bucket on single login
  await Promise.all([
    clearRateLimit(`login:ip-acct:${ip}:${accountKey}`),
    clearRateLimit(`login:acct:${accountKey}`),
  ]);
}
