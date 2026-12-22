/**
 * 故障演练（自动化）：Windows/Redis 不可用时，顾客聊天仓储必须立刻抛 503 业务错误，
 * 不静默退回内存、不长时间挂住请求。
 *
 * 做法：把 redis.client 的 getGuestChatRedis 换成「连接被拒」，然后直接打仓储方法，
 * 断言错误码与 HTTP 状态；这样无需真的停 Redis，也不会影响其他测试文件。
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("../src/infra/cache/redis.client.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/infra/cache/redis.client.js")>();
  return {
    ...actual,
    getGuestChatRedis: vi.fn(async () => {
      throw new Error("connect ECONNREFUSED 127.0.0.1:6379 (simulated)");
    }),
  };
});

const { ERROR_CODES } = await import("@restaurant/shared");
const { BusinessError } = await import("../src/core/errors/business.error.js");
const { guestChatStore } = await import("../src/modules/guest-chat/guest-chat.store.js");

async function expectUnavailable(run: () => Promise<unknown>): Promise<void> {
  const error = await run().then(
    () => null,
    (err: unknown) => err,
  );
  expect(error).toBeInstanceOf(BusinessError);
  const bizError = error as BusinessError;
  expect(bizError.bizCode).toBe(ERROR_CODES.GUEST_CHAT_UNAVAILABLE);
  expect(bizError.httpStatus).toBe(503);
}

describe("Redis 不可用时的降级口径", () => {
  it("读线程列表 / 读消息 / 发消息 均返回 503，而不是静默空列表", async () => {
    await expectUnavailable(() => guestChatStore.listStores());
    await expectUnavailable(() => guestChatStore.listSessionIdsByStore("store-1"));
    await expectUnavailable(() => guestChatStore.listMessages("session-1"));
    await expectUnavailable(() => guestChatStore.getResetEpoch());
    await expectUnavailable(() =>
      guestChatStore.appendMessage(
        {
          id: "m-1",
          sessionId: "session-1",
          storeId: "store-1",
          senderType: "GUEST",
          senderId: "guest-1",
          senderName: "顾客",
          senderRoles: [],
          kind: "TEXT",
          content: "hi",
          createdAt: new Date().toISOString(),
          clientMsgId: "c:test-1",
        },
        { sessionMsgDailyLimit: 1000, dayKey: "2026-12-22" },
      ),
    );
  });

  it("sweep 抢锁失败也走同一条 503 口径（不吞错继续清理）", async () => {
    await expectUnavailable(() => guestChatStore.acquireSweepLock("token-1", 1000));
  });
});