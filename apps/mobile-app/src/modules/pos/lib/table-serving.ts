/**
 * 桌台展示态（App 门店页 / 桌台详情共用）：
 * 物理占用由桌会话状态决定，出餐进度由会话 serving（后端按订单行实时派生）决定。
 * 不存桌台状态字段——加菜/退菜/取消后状态自动回流，不会出现双写不一致。
 */
import type { TableSession } from "@restaurant/shared";

export type TableDisplayState = "IDLE" | "OPENED" | "HELD" | "SERVING" | "SERVED" | "TO_CLEAR";

export const TABLE_DISPLAY_STATE_LABELS: Record<TableDisplayState, string> = {
  IDLE: "空闲",
  OPENED: "已开台",
  HELD: "等叫",
  SERVING: "出餐中",
  SERVED: "已上齐",
  TO_CLEAR: "待清台",
};

/** 派生桌台展示态：待清台优先（SETTLED 是待清台占用态）；OPEN 再看是否已有订单/是否上齐 */
export function deriveTableDisplayState(
  session: Pick<TableSession, "status" | "serving"> | null | undefined,
): TableDisplayState {
  if (!session) return "IDLE";
  if (session.status === "SETTLED") return "TO_CLEAR";
  if (session.status !== "OPEN") return "IDLE";
  switch (session.serving?.state) {
    case "HELD":
      return "HELD";
    case "SERVING":
      return "SERVING";
    case "SERVED":
      return "SERVED";
    default:
      return "OPENED";
  }
}

/** 桌卡左下角一行摘要：优先出餐进度，没有有效菜时回落到已点单数 */
export function tableServingSummaryText(
  session: Pick<TableSession, "status" | "serving" | "orderCount">,
): string {
  const state = deriveTableDisplayState(session);
  const serving = session.serving;
  if (state === "HELD") {
    return `等叫中 · 待上 ${serving.pending} 道`;
  }
  if (state === "SERVING") {
    return serving.pending > 0
      ? `待上 ${serving.pending} 道 · 已上 ${serving.served}/${serving.total}`
      : `已上 ${serving.served}/${serving.total} 道`;
  }
  if (state === "SERVED") return `已上 ${serving.total}/${serving.total} 道`;
  if (state === "OPENED") return session.orderCount > 0 ? `已点 ${session.orderCount} 单` : "尚未点单";
  // 待清台：保留出餐口径，让清台前知道菜是否已上齐
  if (state === "TO_CLEAR") {
    if (serving.state === "SERVED") return "已上齐 · 待清台";
    if (serving.state === "HELD") return `等叫 ${serving.pending} 道 · 待清台`;
    if (serving.state === "SERVING") return `待上 ${serving.pending} 道 · 待清台`;
  }
  if (session.orderCount > 0) return `已点 ${session.orderCount} 单`;
  return "待清台";
}
