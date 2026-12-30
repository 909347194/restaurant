import type { GuestChatChannel } from "../types";

/** 内层「在店桌聊 / 门店咨询」的列顺序，与左右滑动方向一致（左滑 = 下一列） */
export const GUEST_CHANNEL_ORDER: readonly GuestChatChannel[] = ["TABLE", "INQUIRY"];

export type GuestChannelSwipeResult =
  | { scope: "channel"; channel: GuestChatChannel }
  | { scope: "outer"; direction: 1 | -1 };

/**
 * 顾客列内的横滑路由。
 *
 * - 在店桌聊左滑 → 门店咨询；门店咨询右滑 → 在店桌聊：优先消费内层手势；
 * - 只有到达内层两端边界时，才把横滑交还给外层「现场 / 顾客 / 后厨」，
 *   与嵌套轮播的直觉一致，避免在顾客页一横滑就只切外层。
 */
export function resolveGuestChannelSwipe(
  current: GuestChatChannel,
  direction: 1 | -1,
): GuestChannelSwipeResult {
  const next = GUEST_CHANNEL_ORDER[GUEST_CHANNEL_ORDER.indexOf(current) + direction];
  if (next) return { scope: "channel", channel: next };
  return { scope: "outer", direction };
}