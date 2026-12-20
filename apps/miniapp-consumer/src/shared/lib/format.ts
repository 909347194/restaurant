/** 安全解码一次 URL 编码（微信普通链接二维码 scene/q 会带一层编码） */
export function decodeOnce(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** 生成短 toast（Taro 原生 toast，跨端可用） */
export function toastTitle(title: string, icon: "none" | "success" = "none"): string {
  return icon === "success" ? `✓ ${title}` : title;
}

/** 历史订单时间展示：YYYY-MM-DD HH:mm（本地时区） */
export function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 订单菜品摘要：最多展示前 3 个菜名，超出提示「等 N 件」 */
export function orderItemsSummary(
  items: ReadonlyArray<{ goodsName: string; quantity: number }>,
  itemCount: number,
): string {
  if (items.length === 0) return `共 ${itemCount} 件`;
  const names = items
    .slice(0, 3)
    .map((item) => `${item.goodsName}×${item.quantity}`)
    .join("、");
  return itemCount > items.slice(0, 3).reduce((sum, item) => sum + item.quantity, 0) ||
    items.length > 3
    ? `${names} 等 ${itemCount} 件`
    : names;
}
