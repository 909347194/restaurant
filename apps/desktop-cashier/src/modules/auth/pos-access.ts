/**
 * 收银台操作权限判定（唯一入口）。
 *
 * 口径（2026-12-25 用户确认）：
 * - 收银台是「门店现场行为」——开台、点单、收款、结账、清台、交班都归属门店职能线；
 * - 总部账号（超管 / 财务）在收银台**只能监管查看**，不能收款、更不能点单开台；
 *   交班记录的跨店只读走管理端「交班记录」页（`POS_ACCESS.shiftRead`），不在收银台里做。
 * - 因此 `POS_ACCESS.cashier` 不含 SUPER_ADMIN 属设计意图，不是缺漏：
 *   不要把超管加进权限矩阵，而是让页面按这里判「只读监管」并给出说明，不做无声置灰。
 */
import { computed, type ComputedRef } from "vue";
import { POS_ACCESS_PERMISSION } from "@restaurant/shared";
import { useAuthStore } from "./stores/auth.store";

/** 只读横幅文案（总部账号进店查看） */
export const POS_OVERSIGHT_HINT =
  "总部账号在收银台仅可查看：开台、点单、收款、结账、交班都是门店现场操作，请由本店店长或经理完成；跨店交班记录可在管理端「交班记录」查看。";

/** 需要收银写权限却不可用时的提示（按钮 title / toast） */
export const POS_CASHIER_DENIED_HINT = "收款/结账需本店店长或经理权限";
/** 需要前厅写权限却不可用时的提示 */
export const POS_FLOOR_DENIED_HINT = "开台/点单需门店前厅权限（店长、经理、厨师长或员工）";

export interface PosAccess {
  /** 前厅写操作：开台 / 换桌 / 并台 / 点单 / 退菜 */
  canFloor: ComputedRef<boolean>;
  /** 收银写操作：收款 / 结账 / 清台 / 交班 */
  canCashier: ComputedRef<boolean>;
  /** 经营概况：仅门店管理层（员工与总部账号不看门店经营数字） */
  canDashboard: ComputedRef<boolean>;
  /**
   * 总部监管查看：无前厅与收银写权限、但持交班只读（`pos:shift:read`）——
   * 即超管 / 财务这类「进店查看」的账号，收银台对其整体只读。
   */
  oversightOnly: ComputedRef<boolean>;
  /** 只读原因（横幅 / 按钮 title 用），非只读时为空串 */
  readonlyReason: ComputedRef<string>;
}

export function usePosAccess(): PosAccess {
  const auth = useAuthStore();
  const canFloor = computed(() => auth.hasPermission(POS_ACCESS_PERMISSION.floor));
  const canCashier = computed(() => auth.hasPermission(POS_ACCESS_PERMISSION.cashier));
  const canDashboard = computed(() => auth.hasPermission(POS_ACCESS_PERMISSION.dashboard));
  const canShiftRead = computed(() => auth.hasPermission(POS_ACCESS_PERMISSION.shiftRead));
  const oversightOnly = computed(() => !canFloor.value && !canCashier.value && canShiftRead.value);
  return {
    canFloor,
    canCashier,
    canDashboard,
    oversightOnly,
    readonlyReason: computed(() => (oversightOnly.value ? POS_OVERSIGHT_HINT : "")),
  };
}
