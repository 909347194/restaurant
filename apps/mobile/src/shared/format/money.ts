/** 金额格式化：统一两位小数 + 千分位，避免各处 toFixed 口径不一 */
export function formatMoney(value: number): string {
  const safe = Number.isFinite(value) ? value : 0;
  const fixed = Math.round((safe + Number.EPSILON) * 100) / 100;
  return `¥${fixed.toLocaleString("zh-CN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}
