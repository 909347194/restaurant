/**
 * 就绪探针（readiness）判定：liveness 只证明进程活着，readiness 必须证明依赖可用。
 *
 * 当前部署 PostgreSQL + Redis 均为强依赖（顾客聊天必须 Redis，其他模块缓存可降级）。
 * 因此探 PostgreSQL SELECT 1 + Redis PING：任一失败或超时即 not ready（503）。
 * 探活带超时上限：连接池打满/网络黑洞时，探针本身不能挂住编排器的健康检查。
 */
export const READY_DB_PROBE_TIMEOUT_MS = 2_000;

export interface ReadinessResult {
  ready: boolean;
  /** 供探针日志与排障读取的依赖摘要 */
  checks: { db: "up" | "down"; redis?: "up" | "down" };
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("readiness probe timeout")), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * 执行依赖探活：任何拒绝（连接失败/查询报错/超时）都归为 not ready，不向上抛出，
 * 保证 /health/ready 永远给编排器一个确定的 200/503 判定。
 */
export async function checkReadiness(
  probeDb: () => Promise<unknown>,
  probeRedis?: () => Promise<unknown>,
  timeoutMs: number = READY_DB_PROBE_TIMEOUT_MS,
): Promise<ReadinessResult> {
  const dbPromise = withTimeout(probeDb(), timeoutMs)
    .then(() => true)
    .catch(() => false);
  const redisPromise = probeRedis
    ? withTimeout(probeRedis(), timeoutMs)
        .then(() => true)
        .catch(() => false)
    : Promise.resolve(undefined);
  const [dbOk, redisOk] = await Promise.all([dbPromise, redisPromise]);
  const checks: ReadinessResult["checks"] = { db: dbOk ? "up" : "down" };
  if (probeRedis) checks.redis = redisOk ? "up" : "down";
  return { ready: dbOk && (redisOk === undefined || redisOk), checks };
}