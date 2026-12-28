/**
 * 员工端门店咨询总览（从聊天存储读取 scope=STORE 的线程）。
 * 独立成叶模块，避免与 guest-chat.service 形成循环依赖。
 */
import type { GuestChatKind, GuestChatSenderType, GuestChatThreadState } from "@restaurant/shared";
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
  const threadIds = await guestChatStore.listSessionIdsByStore(staff.storeId);
  if (threadIds.length === 0) {
    return { inquiryThreads: [], inquiryUnread: 0, inquiryWaitingCount: 0 };
  }

  const threads: StaffStoreInquiryThreadSummary[] = [];
  for (const threadId of threadIds) {
    const meta = await guestChatStore.getSessionMeta(threadId);
    if (!meta || meta.storeId !== staff.storeId || meta.scope !== "STORE") continue;
    if (!meta.lastKind && (meta.seq ?? 0) === 0) continue;
    const state: GuestChatThreadState = meta.closed ? "CLOSED" : "ACTIVE";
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