/**
 * 分布式限流存储：express-rate-limit + Redis（多实例共享计数）。
 * sendCommand 每次通过懒连接 Redis 客户端执行；Redis 不可用时调用方配置 passOnStoreError 失败放行，
 * 不因限流存储故障拖垮整站。
 */
import { randomUUID } from "node:crypto";
import { RedisStore } from "rate-limit-redis";
import { env } from "../config/env.js";
import { getGuestChatRedis } from "../../infra/cache/redis.client.js";

export function createRedisRateLimitStore(prefix: string): RedisStore {
  // 测试环境每个 createApp 实例用独立前缀，避免同一进程多个测试 App 共享计数互相干扰
  const scope =
    env.NODE_ENV === "test" ? `${prefix}:${randomUUID().slice(0, 8)}` : prefix;
  return new RedisStore({
    prefix: `rl:${scope}:`,
    sendCommand: async (...args: string[]) => {
      // 等待 Redis ready（最多 1 秒）；不可用则抛错，由 passOnStoreError 失败放行
      const redis = await getGuestChatRedis(1_000);
      return (await redis.call(args[0]!, ...args.slice(1))) as never;
    },
  });
}