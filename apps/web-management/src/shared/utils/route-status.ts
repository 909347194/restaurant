/**
 * 列表页从 URL `?status=` 读取初始筛选（工作台「待办中心」点进来要落在筛选后的列表）。
 * 只接受白名单内的枚举值：非法/缺省/数组都回 ''（全部），不让 URL 决定查询语义。
 */
export function initialStatus<T extends string>(
  raw: unknown,
  allowed: readonly T[],
): T | "" {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : "";
}