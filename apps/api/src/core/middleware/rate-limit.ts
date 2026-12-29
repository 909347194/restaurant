/**
 * 分布式限流存储：express-rate-limit + Redis（多实例共享计数）。
 * sendCommand 每次通过懒连接 Redis 客户端执行；Redis 不可用时调用方配置 passOnStoreError 失败放行，
 * 不因限流存储故障拖垮整站。
 */
import { randomUUID } from "node:crypto";
import { RedisStore } from "rate-limit-redis";
import { env } from "../config/env.js";
import { getGuestChatRedis } from "../../infra/cache/redis.client.js";

/**
 * 限流 IP 归一化：IPv6 收敛到 /56 网段、IPv4-mapped 还原成 IPv4，避免攻击者轮换同网段 IPv6 地址绕过按 IP 限流。
 * 等价于 express-rate-limit v8 的 ipKeyGenerator(ip, 56)（当前 API 装的是 v7，没有该导出）。
 */
export function normalizeIpForKey(input: string): string {
  let ip = (input || "unknown").trim().toLowerCase();
  const zoneAt = ip.indexOf("%");
  if (zoneAt >= 0) ip = ip.slice(0, zoneAt);
  if (ip.startsWith("::ffff:") && ip.includes(".")) return ip.slice("::ffff:".length);
  if (!ip.includes(":")) return ip;
  const [head, tail] = ip.split("::");
  const headParts = head ? head.split(":") : [];
  const tailParts = tail !== undefined && tail ? tail.split(":") : [];
  // 内嵌 IPv4（如 2001:db8::192.0.2.1）按普通段计，只需要前 4 段
  const missing = Math.max(0, 8 - headParts.length - tailParts.length);
  const parts = [
    ...headParts,
    ...Array.from({ length: missing }, () => "0"),
    ...tailParts,
  ];
  const first3 = parts
    .slice(0, 3)
    .map((part) => (part || "0").padStart(4, "0"))
    .join(":");
  const fourth = (parseInt(parts[3] || "0", 16) || 0) >> 8;
  return `${first3}:${fourth.toString(16).padStart(2, "0")}::/56`;
}

export function createRedisRateLimitStore(prefix: string): RedisStore {
  // 测试环境每个 createApp 实例用独立前缀，避免同一进程多个测试 App 共享计数互相干扰
  const scope =
    env.NODE_ENV === "test" ? `${prefix}:${randomUUID().slice(0, 8)}` : prefix;
  const store = new RedisStore({
    prefix: `rl:${scope}:`,
    sendCommand: async (...args: string[]) => {
      // 等待 Redis ready（最多 1 秒）；不可用则抛错，由 passOnStoreError 失败放行
      const redis = await getGuestChatRedis(1_000);
      return (await redis.call(args[0]!, ...args.slice(1))) as never;
    },
  });
  // rate-limit-redis 在构造函数里直接调用 loadIncrementScript/loadGetScript 且不接 rejection：
  // API 冷启动或 Redis 短暂重启未就绪时会变成未处理拒绝并直接终止进程（本应失败放行）。
  // 这里显式兜底；后续真正请求在 retryableIncrement 捕获失败后会重新 SCRIPT LOAD，自愈。
  const scriptLoader = store as unknown as {
    incrementScriptSha?: Promise<unknown>;
    getScriptSha?: Promise<unknown>;
  };
  void scriptLoader.incrementScriptSha?.catch(() => undefined);
  void scriptLoader.getScriptSha?.catch(() => undefined);
  return store;
}
/**
 * 非 HTTP 通道（Socket 事件）的固定窗口限流：Redis INCR + PEXPIRE 原子执行，多实例共享计数。
 * Redis 不可用时退回进程内固定窗口兜底，避免限流存储故障时语音对讲完全裸奔。
 */
interface LocalBucket {
  count: number;
  expiresAt: number;
}
const localRateBuckets = new Map<string, LocalBucket>();

function consumeLocalRateLimit(key: string, limit: number, windowMs: number): RateLimitDecision {
  const now = Date.now();
  if (localRateBuckets.size > 5000) {
    for (const [k, bucket] of localRateBuckets) {
      if (bucket.expiresAt <= now) localRateBuckets.delete(k);
    }
  }
  const current = localRateBuckets.get(key);
  const bucket = current && current.expiresAt > now ? current : { count: 0, expiresAt: now + windowMs };
  bucket.count += 1;
  localRateBuckets.set(key, bucket);
  return {
    allowed: bucket.count <= limit,
    retryAfterSec: Math.max(1, Math.ceil((bucket.expiresAt - now) / 1000)),
  };
}

export interface RateLimitDecision {
  allowed: boolean;
  retryAfterSec: number;
}

export async function consumeRateLimit(
  bucketName: string,
  subject: string,
  limit: number,
  windowMs: number,
): Promise<RateLimitDecision> {
  const windowId = Math.floor(Date.now() / windowMs);
  const key = `ratelimit:${bucketName}:${subject}:${windowId}`;
  try {
    const redis = await getGuestChatRedis(1_000);
    const count = (await redis.eval(
      "local c = redis.call('INCR', KEYS[1]); if c == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]); end; return c",
      1,
      key,
      String(windowMs + 1_000),
    )) as number;
    const ttlMs = await redis.pttl(key);
    return {
      allowed: count <= limit,
      retryAfterSec: Math.max(1, Math.ceil((ttlMs > 0 ? ttlMs : windowMs) / 1000)),
    };
  } catch {
    return consumeLocalRateLimit(key, limit, windowMs);
  }
}
