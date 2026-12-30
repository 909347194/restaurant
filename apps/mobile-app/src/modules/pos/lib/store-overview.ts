/**
 * 门店「现场」页的展示模型（纯函数，便于单测）：
 * - 桌卡主摘要与「优先处理」标签只在卡片 / 提醒条上使用，桌台详情浮层仍复用 table-serving 的口径；
 * - 外带单列表把「订单状态」和「收款状态」合成一个可执行徽标，避免“已下单 + 待收款”叠两个标签。
 */
import type { Order, TableSession } from "@restaurant/shared";
import { deriveTableDisplayState } from "./table-serving";

export type AttentionTone = "warning" | "sky" | "primary";

export interface TableAttention {
  /** 越小越先处理：待清台 → 等叫 → 待上菜 → 待收款 */
  priority: number;
  label: string;
  tone: AttentionTone;
}

/**
 * 桌卡底部摘要：状态徽标已经写了「等叫 / 出餐中 / 待清台」，这里不再重复，
 * 只补充员工下一步最需要知道的数字（还差几道、是否点过单）。
 */
export function tableCardSummaryText(
  session: Pick<TableSession, "status" | "serving" | "orderCount">,
): string {
  const state = deriveTableDisplayState(session);
  const serving = session.serving;
  switch (state) {
    case "HELD":
      return serving.total > 0 ? `待上 ${serving.pending} 道` : "等叫中";
    case "SERVING":
      return serving.total > 0 ? `待上 ${serving.pending} 道` : "出餐中";
    case "SERVED":
      return serving.total > 0 ? `已上 ${serving.served}/${serving.total} 道` : "菜品已上齐";
    case "OPENED":
      return session.orderCount > 0 ? `已点 ${session.orderCount} 单` : "尚未点单";
    case "TO_CLEAR":
      if (serving.state === "SERVED") {
        return serving.total > 0 ? `已上 ${serving.served}/${serving.total} 道` : "菜品已上齐";
      }
      if (serving.state === "HELD") return `等叫 ${serving.pending} 道`;
      if (serving.state === "SERVING") return `待上 ${serving.pending} 道`;
      return "已结账";
    default:
      return "";
  }
}

/**
 * 该桌是否需要员工立刻处理；不需要返回 null（空闲、等客点单等不进提醒条）。
 * 待收款只在后厨已经无待上菜时提醒，避免和“待上 N 道”抢焦点。
 */
export function tableAttentionOf(
  session: Pick<TableSession, "status" | "serving" | "unpaidAmount"> | null | undefined,
): TableAttention | null {
  if (!session) return null;
  const state = deriveTableDisplayState(session);
  const serving = session.serving;
  if (state === "TO_CLEAR") return { priority: 0, label: "待清台", tone: "warning" };
  if (state === "HELD") {
    return {
      priority: 1,
      label: `等叫 · 待上 ${serving.pending} 道`,
      tone: "sky",
    };
  }
  if (state === "SERVING" && serving.pending > 0) {
    return { priority: 2, label: `待上 ${serving.pending} 道`, tone: "primary" };
  }
  if (session.status === "OPEN" && session.unpaidAmount > 0 && state === "SERVED") {
    return { priority: 3, label: "待收款", tone: "warning" };
  }
  return null;
}

export type TakeoutBadgeTone = "warning" | "info" | "primary";

/**
 * 外带单卡片右上角唯一状态徽标：
 * 已下单未收款 = 待收款；已收款未开始做 = 待制作；制作中 = 制作中。
 */
export function takeoutBadgeOf(status: Order["status"]): {
  label: string;
  tone: TakeoutBadgeTone;
} {
  switch (status) {
    case "CREATED":
      return { label: "待收款", tone: "warning" };
    case "PAID":
      return { label: "待制作", tone: "info" };
    case "PREPARING":
      return { label: "制作中", tone: "primary" };
    case "COMPLETED":
      return { label: "已完成", tone: "primary" };
    case "CANCELLED":
    default:
      return { label: "已取消", tone: "info" };
  }
}