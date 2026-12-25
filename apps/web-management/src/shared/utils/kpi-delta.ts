/**
 * 报表类 KPI 的环比计算（零依赖纯函数，管理端各处共用）。
 *
 * 口径（与 2026-12-25 总部工作台一致）：
 * - 环比 = (本期 − 上期) / 上期，保留 1 位小数；上期 ≤ 0 时不给百分比（没有业务含义），返回 null → 显示「—」；
 * - 比率类指标（成本率等）用「百分点差（pp）」而不是百分比变化：35.2% → 36.4% 是 +1.2pp，不是 +3.4%；
 * - 上一周期 = 与本期等长、紧邻在前的自然日区间（纯字符串运算，不涉时区）。
 */

/** 环比百分比（保留 1 位小数）。上期 ≤ 0 或数据非法时返回 null（无基期）。 */
export function deltaPct(current: number, previous: number): number | null {
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous <= 0) return null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

/** 百分点差（pp）：仅用于本身就是百分数的指标，保留 1 位小数。 */
export function deltaPoint(current: number, previous: number): number | null {
  if (!Number.isFinite(current) || !Number.isFinite(previous)) return null;
  return Math.round((current - previous) * 10) / 10;
}

/** 环比展示：+12.4% / -3.2% / 0.0% / —（无基期） */
export function formatDeltaPct(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  if (value > 0) return `+${value.toFixed(1)}%`;
  return `${value.toFixed(1)}%`;
}

/** 百分点差展示：+1.2pp / -0.8pp / 0.0pp / — */
export function formatDeltaPoint(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  if (value > 0) return `+${value.toFixed(1)}pp`;
  return `${value.toFixed(1)}pp`;
}

/** 环比方向：用于着色（涨/跌/持平/无基期） */
export function deltaTone(value: number | null | undefined): "up" | "down" | "flat" | "none" {
  if (value === null || value === undefined || !Number.isFinite(value)) return "none";
  if (value > 0) return "up";
  if (value < 0) return "down";
  return "flat";
}

/**
 * 与 [startDate, endDate] 等长、紧邻在前的上一周期（北京自然日、纯字符串运算不涉时区）。
 * 例：2026-12-25 ~ 2026-12-25 → 2026-12-24 ~ 2026-12-24；
 *     2026-12-01 ~ 2026-12-30（30 天）→ 2026-11-01 ~ 2026-11-30。
 * 入参非法或区间倒挂时返回 null。
 */
export function previousRange(
  startDate: string,
  endDate: string,
): { startDate: string; endDate: string } | null {
  const DAY_MS = 86_400_000;
  const start = Date.parse(`${startDate}T00:00:00.000Z`);
  const end = Date.parse(`${endDate}T00:00:00.000Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  const spanDays = Math.round((end - start) / DAY_MS) + 1;
  const prevEnd = new Date(start - DAY_MS);
  const prevStart = new Date(start - spanDays * DAY_MS);
  return {
    startDate: prevStart.toISOString().slice(0, 10),
    endDate: prevEnd.toISOString().slice(0, 10),
  };
}
