/** 门店现场用的展示格式化（纯函数，便于单测与各组件复用） */

/** 开台时长：不足 1 小时只显示分钟，超过则 `1h20m`（前台喊"这桌坐了多久"时按这个口径） */
export function formatDuration(fromIso: string, now: number): string {
  const minutes = Math.max(0, Math.floor((now - new Date(fromIso).getTime()) / 60_000));
  if (minutes < 60) return `${minutes} 分钟`;
  return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, "0")}m`;
}

/** 本地时钟 `HH:mm`（订单/开台时间的紧凑写法；跨日时由调用方另行标注） */
export function formatClock(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "--:--";
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

/** 订单号尾段（订单号较长，列表里只展示末 6 位，完整号放辅助文案） */
export function shortOrderNo(orderNo: string): string {
  return orderNo.length > 8 ? orderNo.slice(-6) : orderNo;
}

/** 从错误对象上取可读文案（axios/ApiError 的 message 已经是中文业务文案） */
export function readableError(error: unknown, fallback = "操作失败，请稍后重试"): string {
  if (error && typeof error === "object" && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message.trim()) return message;
  }
  return fallback;
}
