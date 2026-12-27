/**
 * 收银台当日日结锁定状态（Pinia）：供前厅常驻横幅与收款/售后入口前置拦截共享。
 *
 * - 单一事实源：GET /settlements/today-lock（最小只读，普通收银员可查）+ SETTLEMENT_LOCK_CHANGED 实时事件；
 * - 按 storeId 归属，切店后旧店状态不会误拦新店；仅内存，登出/切店重置；
 * - 拉取失败不误判为锁定，后端 settlement.guard 的 409 仍兜底跨日单。
 */
import { computed, ref } from "vue";
import { defineStore } from "pinia";
import {
  beijingBizDate,
  type SettlementLockChangedEventPayload,
  type TodaySettlementLock,
} from "@restaurant/shared";
import { settlementApi } from "@/modules/settlement/api/settlement.api";

export const useSettlementLockStore = defineStore("settlementLock", () => {
  const info = ref<TodaySettlementLock | null>(null);
  const loading = ref(false);

  const isLocked = computed(() => Boolean(info.value?.locked));
  const lockedHint = computed(() => {
    const cur = info.value;
    if (!cur?.locked) return "";
    const by = cur.lockedByName ? `（${cur.lockedByName}）` : "";
    return `${cur.bizDate} 已完成日结锁定${by}，暂停收款与售后调整；如需继续请先由店长/总部反结`;
  });

  /** 只对当前门店生效，防止切店瞬间用到上一家门店的锁定态 */
  function isLockedFor(storeId: string): boolean {
    return Boolean(storeId && info.value?.storeId === storeId && info.value.locked);
  }

  function reset(): void {
    info.value = null;
    loading.value = false;
  }

  async function refresh(storeId: string): Promise<void> {
    if (!storeId) {
      reset();
      return;
    }
    loading.value = true;
    try {
      info.value = await settlementApi.todayLock(storeId);
    } catch {
      // 不误判为锁定；后端守卫仍兜底
    } finally {
      loading.value = false;
    }
  }

  /** 实时事件同步：只接受今天的事件，返回锁定态是否发生变化（用于提示） */
  function applyEvent(payload: SettlementLockChangedEventPayload): boolean {
    if (payload.bizDate !== beijingBizDate()) return false;
    if (info.value && info.value.storeId !== payload.storeId) return false;
    const locked = payload.status === "LOCKED";
    const changed = !info.value || info.value.locked !== locked;
    info.value = {
      storeId: payload.storeId,
      bizDate: payload.bizDate,
      locked,
      lockedAt: payload.lockedAt,
      lockedByName: payload.lockedByName,
    };
    return changed;
  }

  return { info, loading, isLocked, lockedHint, isLockedFor, refresh, applyEvent, reset };
});
