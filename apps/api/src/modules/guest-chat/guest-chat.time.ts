/** 顾客聊天时间口径：业务日按 Asia/Shanghai 04:00 切分（固定 UTC+8，无夏令时）。 */
export const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
export const DAY_MS = 24 * 60 * 60 * 1000;
/** 默认业务日切分点（Asia/Shanghai 04:00） */
export const GUEST_CHAT_RESET_HOUR = 4;

/** Asia/Shanghai 自然日期键（YYYY-MM-DD），用于临时文件目录与配额日键 */
export function shanghaiDateKey(date: Date = new Date()): string {
  const shifted = new Date(date.getTime() + SHANGHAI_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const d = String(shifted.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** 业务日键：04:00 前仍归属前一个业务日 */
export function guestChatDayKey(
  now: Date = new Date(),
  resetHour: number = GUEST_CHAT_RESET_HOUR,
): string {
  return shanghaiDateKey(new Date(now.getTime() - resetHour * 60 * 60 * 1000));
}

/** 业务日起点（Asia/Shanghai 04:00）的时间戳（毫秒） */
export function guestChatBusinessDayStartMs(
  now: Date = new Date(),
  resetHour: number = GUEST_CHAT_RESET_HOUR,
): number {
  const shifted = now.getTime() + SHANGHAI_OFFSET_MS - resetHour * 60 * 60 * 1000;
  const dayStartShifted = Math.floor(shifted / DAY_MS) * DAY_MS;
  return dayStartShifted + resetHour * 60 * 60 * 1000 - SHANGHAI_OFFSET_MS;
}