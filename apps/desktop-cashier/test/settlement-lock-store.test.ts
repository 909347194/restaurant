/**
 * 前厅当日日结锁定状态单测：最小状态拉取、按门店隔离、实时事件同步与提示文案。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { beijingBizDate } from "@restaurant/shared";
import type { TodaySettlementLock } from "@restaurant/shared";
import { settlementApi } from "@/modules/settlement/api/settlement.api";
import { useSettlementLockStore } from "@/stores/settlement-lock.store";

vi.mock("@/modules/settlement/api/settlement.api", () => ({
  settlementApi: { todayLock: vi.fn() },
}));

const STORE_A = "11111111-1111-4111-8111-111111111111";
const STORE_B = "22222222-2222-4222-8222-222222222222";
const today = beijingBizDate();

const lockedInfo: TodaySettlementLock = {
  storeId: STORE_A,
  bizDate: today,
  locked: true,
  lockedAt: `${today}T10:00:00.000Z`,
  lockedByName: "王店长",
};

beforeEach(() => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
});

describe("useSettlementLockStore", () => {
  it("refresh 拉取本店今日锁定态，isLockedFor 按 storeId 隔离", async () => {
    vi.mocked(settlementApi.todayLock).mockResolvedValue(lockedInfo);
    const store = useSettlementLockStore();
    await store.refresh(STORE_A);
    expect(settlementApi.todayLock).toHaveBeenCalledWith(STORE_A);
    expect(store.isLocked).toBe(true);
    expect(store.isLockedFor(STORE_A)).toBe(true);
    expect(store.isLockedFor(STORE_B)).toBe(false);
    expect(store.lockedHint).toContain(today);
    expect(store.lockedHint).toContain("王店长");
  });

  it("实时事件切换锁定/反结，并忽略非今日事件与跨店事件", () => {
    const store = useSettlementLockStore();
    const changed = store.applyEvent({
      storeId: STORE_A,
      bizDate: today,
      status: "LOCKED",
      lockedAt: "2026-12-28T10:00:00.000Z",
      lockedByName: "李店长",
      unlockedByName: null,
      at: "2026-12-28T10:00:00.000Z",
    });
    expect(changed).toBe(true);
    expect(store.isLockedFor(STORE_A)).toBe(true);
    expect(store.lockedHint).toContain("李店长");

    const stale = store.applyEvent({
      storeId: STORE_A,
      bizDate: "2020-01-01",
      status: "OPEN",
      lockedAt: null,
      lockedByName: null,
      unlockedByName: "李店长",
      at: "2020-01-01T10:00:00.000Z",
    });
    expect(stale).toBe(false);
    expect(store.isLocked).toBe(true);

    const unlocked = store.applyEvent({
      storeId: STORE_A,
      bizDate: today,
      status: "OPEN",
      lockedAt: null,
      lockedByName: null,
      unlockedByName: "李店长",
      at: "2026-12-28T11:00:00.000Z",
    });
    expect(unlocked).toBe(true);
    expect(store.isLocked).toBe(false);
    expect(store.lockedHint).toBe("");
  });

  it("拉取失败不误判为锁定；切店/登出 reset 清空状态", async () => {
    vi.mocked(settlementApi.todayLock).mockRejectedValue(new Error("网络异常"));
    const store = useSettlementLockStore();
    await store.refresh(STORE_A);
    expect(store.isLocked).toBe(false);

    vi.mocked(settlementApi.todayLock).mockResolvedValue(lockedInfo);
    await store.refresh(STORE_A);
    expect(store.isLocked).toBe(true);
    store.reset();
    expect(store.info).toBeNull();
    expect(store.isLockedFor(STORE_A)).toBe(false);
  });
});
