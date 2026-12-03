interface RateEntry {
  count: number;
  resetAt: number;
}

const memoryStore = new Map<string, RateEntry>();
const WINDOW_SECONDS = 15 * 60; // 15 minutes
const MAX_ATTEMPTS = 8;

async function upstashCommand(args: Array<string | number>): Promise<unknown> {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;

  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(args),
    cache: "no-store",
  });
  if (!res.ok) return null;
  const json = (await res.json()) as { result?: unknown };
  return json.result ?? null;
}

export async function checkLoginRateLimit(key: string): Promise<{
  allowed: boolean;
  retryAfterSeconds: number;
}> {
  if (
    process.env.UPSTASH_REDIS_REST_URL &&
    process.env.UPSTASH_REDIS_REST_TOKEN
  ) {
    try {
      const redisKey = `rl:login:${key}`;
      const countRaw = await upstashCommand(["GET", redisKey]);
      const count = typeof countRaw === "string" ? parseInt(countRaw, 10) : 0;
      if (count >= MAX_ATTEMPTS) {
        const ttlRaw = await upstashCommand(["TTL", redisKey]);
        const retryAfterSeconds =
          typeof ttlRaw === "number" && ttlRaw > 0 ? ttlRaw : WINDOW_SECONDS;
        return { allowed: false, retryAfterSeconds };
      }
      return { allowed: true, retryAfterSeconds: 0 };
    } catch {
      // Fallback to in-memory limiter
    }
  }

  const now = Date.now();
  const entry = memoryStore.get(key);
  if (!entry || entry.resetAt <= now) {
    return { allowed: true, retryAfterSeconds: 0 };
  }
  if (entry.count >= MAX_ATTEMPTS) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
    };
  }
  return { allowed: true, retryAfterSeconds: 0 };
}

export async function recordFailedLogin(key: string): Promise<void> {
  if (
    process.env.UPSTASH_REDIS_REST_URL &&
    process.env.UPSTASH_REDIS_REST_TOKEN
  ) {
    try {
      const redisKey = `rl:login:${key}`;
      const newCount = await upstashCommand(["INCR", redisKey]);
      if (newCount === 1) {
        await upstashCommand(["EXPIRE", redisKey, WINDOW_SECONDS]);
      }
      return;
    } catch {
      // Fallback
    }
  }

  const now = Date.now();
  const existing = memoryStore.get(key);
  if (!existing || existing.resetAt <= now) {
    memoryStore.set(key, {
      count: 1,
      resetAt: now + WINDOW_SECONDS * 1000,
    });
  } else {
    existing.count += 1;
  }
}

export async function clearLoginRateLimit(key: string): Promise<void> {
  if (
    process.env.UPSTASH_REDIS_REST_URL &&
    process.env.UPSTASH_REDIS_REST_TOKEN
  ) {
    try {
      await upstashCommand(["DEL", `rl:login:${key}`]);
    } catch {
      // Ignore
    }
  }
  memoryStore.delete(key);
}
