/**
 * 员工端门店咨询总览（从聊天存储读取 scope=STORE 的线程）。
 * 独立成叶模块，避免与 guest-chat.service 形成循环依赖。
 */
import type { GuestChatKind, GuestChatSenderType, GuestChatThreadState } from "@restaurant/shared";
import { loadStoreConsumerSettings } from "../consumer/consumer.config.service.js";
import { guestChatStore } from "../guest-chat/guest-chat.store.js";

export interface StaffStoreInquiryThreadSummary {
  threadId: string;
  guestLabel: string;
  state: GuestChatThreadState;
  closedAt: string | null;
  lastMessage: {
    kind: GuestChatKind;
    preview: string;
    senderType: GuestChatSenderType;
    createdAt: string;
  } | null;
  unreadCount: number;
  waitingForReply: boolean;
  lastAt: string;
}

export interface StoreInquiryOverviewPart {
  inquiryThreads: StaffStoreInquiryThreadSummary[];
  inquiryUnread: number;
  inquiryWaitingCount: number;
}

/** 本店门店咨询线程：仅展示已产生消息的 scope=STORE 线程；待回复优先 + 最近消息倒序 */
export async function buildStoreInquiryOverview(staff: {
  userId: string;
  storeId: string;
}): Promise<StoreInquiryOverviewPart> {
  const [threadIds, settings] = await Promise.all([
    guestChatStore.listSessionIdsByStore(staff.storeId),
    loadStoreConsumerSettings(staff.storeId),
  ]);
  if (threadIds.length === 0) {
    return { inquiryThreads: [], inquiryUnread: 0, inquiryWaitingCount: 0 };
  }

  const threads: StaffStoreInquiryThreadSummary[] = [];
  for (const threadId of threadIds) {
    // 总览是巡检路径：只读不续期，避免员工开着列表就让旧线程/桌聊的 TTL 无限滑动
    const meta = await guestChatStore.peekSessionMeta(threadId);
    if (!meta || meta.storeId !== staff.storeId || meta.scope !== "STORE") continue;
    if (!meta.lastKind && (meta.seq ?? 0) === 0) continue;
    // 门店关闭「联系门店」后，已有线程按已结束处理（只读可查、不再计入未读/待回复）
    const state: GuestChatThreadState =
      meta.closed || !settings.inquiryEnabled ? "CLOSED" : "ACTIVE";
    const lastSenderType = meta.lastSenderType ?? "GUEST";
    const lastAt = meta.lastAt ?? new Date().toISOString();
    const waitingForReply = state === "ACTIVE" && lastSenderType === "GUEST";
    const unreadCount =
      state === "ACTIVE" ? await guestChatStore.countUnread(staff.userId, threadId) : 0;
    threads.push({
      threadId,
      guestLabel: meta.guestLabel ?? "门店访客",
      state,
      closedAt: meta.closedAt,
      lastMessage: meta.lastKind
        ? {
            kind: meta.lastKind,
            preview: meta.lastPreview ?? (meta.lastKind === "IMAGE" ? "[图片]" : ""),
            senderType: lastSenderType,
            createdAt: lastAt,
          }
        : null,
      unreadCount,
      waitingForReply,
      lastAt,
    });
  }

  threads.sort((a, b) => {
    if (a.state !== b.state) return a.state === "ACTIVE" ? -1 : 1;
    if (a.waitingForReply !== b.waitingForReply) return a.waitingForReply ? -1 : 1;
    const diff = Date.parse(b.lastAt) - Date.parse(a.lastAt);
    if (diff !== 0) return diff;
    return a.threadId.localeCompare(b.threadId);
  });
  const activeThreads = threads.filter((thread) => thread.state === "ACTIVE");
  return {
    inquiryThreads: threads,
    inquiryUnread: activeThreads.reduce((sum, thread) => sum + thread.unreadCount, 0),
    inquiryWaitingCount: activeThreads.filter((thread) => thread.waitingForReply).length,
  };
}