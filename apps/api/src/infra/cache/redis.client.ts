/**
 * Redis 客户端（可选依赖）：
 * - 用已装的 ioredis，连接串来自 env.REDIS_URL；
 * - 懒连接 + 失败静默：环境没起 Redis 时不阻断进程，命令快速失败走降级（查库重算）；
 * - 业务侧只通过 withCache/withVersion 等封装访问，不直接摸客户端。
 *
 * 为什么不是 fail-fast：架构 7.3 的 RBAC 缓存是性能优化，不是正确性依赖。
 * Redis 挂了应当"慢但正确"（查库），而不是全站 403 或起不来。
 */
import { Redis } from "ioredis";
import { env } from "../../core/config/env.js";
import { pinoLogger } from "../../core/middleware/logger.js";

let client: Redis | null = null;
let warned = false;

/** 获取客户端（懒连接）；连接异常返回 null，调用方走降级。 */
export function getRedis(): Redis | null {
  if (client) return client;
  try {
    client = new Redis(env.REDIS_URL, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false, // 未连接时命令立即失败，不排队等待
      retryStrategy: (times: number) => (times > 3 ? null : Math.min(times * 100, 1000)),
    });
    // error 事件必须监听，否则未连接时 ioredis 会抛 unhandled error
    client.on("error", () => {
      if (!warned) {
        pinoLogger.warn("Redis 不可用，RBAC 权限缓存降级为查库计算");
        warned = true;
      }
    });
    void client.connect().catch(() => {
      // 连接失败交给 error 监听处理，这里吞掉避免 unhandled rejection
    });
  } catch {
    return null;
  }
  return client;
}

/** Redis 字符串读；失败返回 null（触发降级）。 */
export async function cacheGet(key: string): Promise<string | null> {
  const redis = getRedis();
  if (!redis) return null;
  try {
    return await redis.get(key);
  } catch {
    return null;
  }
}

/** Redis 字符串写（best-effort，失败不影响主流程）。 */
export async function cacheSet(key: string, value: string, ttlSeconds: number): Promise<void> {
  const redis = getRedis();
  if (!redis) return;
  try {
    await redis.set(key, value, "EX", ttlSeconds);
  } catch {
    // 写缓存失败不影响鉴权正确性
  }
}

/**
 * 递增全局版本号；返回新值。失败返回 null（降级时各进程用本地版本号）。
 *
 * 为什么要重试：客户端是懒连接 + `enableOfflineQueue: false`，进程刚起来就立刻
 * INCR（典型场景就是 globalSetup 里的 seedRbacConfig）时，连接往往还没建立，
 * 第一次命令会被直接拒掉。这一下失败看起来无害（返回 null 走本地版本号），
 * 实际后果很严重：远端版本号停在旧值，而 Redis 里旧版本的权限集可能缺新加的
 * 权限码 —— 于是「数据库授了权、接口还是 403」。重试几次的成本远低于排这种问题。
 */
export async function cacheIncr(key: string): Promise<number | null> {
  const redis = getRedis();
  if (!redis) return null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await redis.incr(key);
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  return null;
}

/** 进程退出时断开连接。 */
export async function closeRedis(): Promise<void> {
  if (client) {
    try {
      await client.quit();
    } catch {
      // 忽略退出时的连接错误
    }
    client = null;
  }
}
