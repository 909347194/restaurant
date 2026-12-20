/**
 * 会话内存管理：
 * - 内部人员（管理员/财务/员工）会话只存在内存，不落库；进程重启即丢失（明确取舍）；
 * - 每轮只保留最近 memorySize 条，发给模型前截到 windowSize；
 * - 容量上限 LRU 淘汰；同 sessionId 串行化，避免并发写乱序。
 */
import { AGENT_CONTEXT_DEFAULTS } from "@restaurant/shared";
import type { AgentLike } from "./agent.types.js";

export interface CachedSession {
  agent: AgentLike;
  /** 会话归属：顾客 guestId 或员工 userId，用于越权校验 */
  ownerKey: string;
  /** 角色快照：身份变化时（如提权）需重建，防止闭包沿用旧权限 */
  role: string;
  lastActiveAt: number;
}

/**
 * 会话缓存 + 串行队列。
 * key 用 `${ownerKey}:${sessionId}` 隔离，避免不同用户 sessionId 撞车。
 */
export class SessionRegistry {
  private readonly sessions = new Map<string, CachedSession>();
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(private readonly maxSessions = AGENT_CONTEXT_DEFAULTS.MAX_SESSIONS) {}

  static key(ownerKey: string, sessionId: string): string {
    return `${ownerKey}:${sessionId}`;
  }

  get(ownerKey: string, sessionId: string): CachedSession | undefined {
    return this.sessions.get(SessionRegistry.key(ownerKey, sessionId));
  }

  set(ownerKey: string, sessionId: string, session: CachedSession): void {
    const key = SessionRegistry.key(ownerKey, sessionId);
    this.sessions.set(key, session);
    this.touch(key);
    this.evictIfNeeded();
  }

  delete(ownerKey: string, sessionId: string): void {
    const key = SessionRegistry.key(ownerKey, sessionId);
    this.sessions.delete(key);
    this.queues.delete(key);
  }

  /** 同一会话串行执行：返回上一任务完成后的 Promise 链 */
  enqueue<T>(ownerKey: string, sessionId: string, task: () => Promise<T>): Promise<T> {
    const key = SessionRegistry.key(ownerKey, sessionId);
    const prev = this.queues.get(key) ?? Promise.resolve();
    const next = prev.then(task, task);
    this.queues.set(
      key,
      next.catch(() => undefined),
    );
    // 完成后清理队列条目，避免无限增长
    void next.finally(() => {
      if (this.queues.get(key) === next) this.queues.delete(key);
    });
    return next;
  }

  /** LRU：按最后活跃时间淘汰最旧的会话 */
  private touch(key: string): void {
    const session = this.sessions.get(key);
    if (session) session.lastActiveAt = Date.now();
  }

  private evictIfNeeded(): void {
    while (this.sessions.size > this.maxSessions) {
      let oldestKey: string | undefined;
      let oldestAt = Infinity;
      for (const [key, session] of this.sessions) {
        if (session.lastActiveAt < oldestAt) {
          oldestAt = session.lastActiveAt;
          oldestKey = key;
        }
      }
      if (!oldestKey) break;
      this.sessions.delete(oldestKey);
      this.queues.delete(oldestKey);
    }
  }

  /** 清空（测试用） */
  clear(): void {
    this.sessions.clear();
    this.queues.clear();
  }
}
