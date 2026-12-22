import { guestChatPreview, type GuestChatBubble } from "@restaurant/consumer-core";
import type { GuestChatReplyPreview } from "@restaurant/shared";

/** 相邻消息间隔超过 5 分钟插一条时间分隔 */
const TIME_GAP_MS = 5 * 60_000;

export const CHAT_QUICK_CHIPS = ["麻烦加壶水", "帮忙拿点纸巾", "可以结账了吗", "有菜还没上"];

export type ChatRow =
  | { type: "time"; key: string; label: string }
  | { type: "msg"; key: string; bubble: GuestChatBubble };

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

export function formatChatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) return hm;
  const sameYear = d.getFullYear() === now.getFullYear();
  return sameYear
    ? `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`
    : `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
}

/** 把气泡列表摊平成「时间分隔 / 消息」行（首条之前必有一条时间） */
export function buildChatRows(bubbles: GuestChatBubble[]): ChatRow[] {
  const rows: ChatRow[] = [];
  let prevAt: number | null = null;
  for (const bubble of bubbles) {
    const at = new Date(bubble.createdAt).getTime();
    const needTime =
      prevAt === null || !Number.isFinite(at) || Math.abs(at - prevAt) > TIME_GAP_MS;
    if (needTime) {
      rows.push({ type: "time", key: `time:${bubble.id}`, label: formatChatTime(bubble.createdAt) });
    }
    rows.push({ type: "msg", key: bubble.id, bubble });
    if (Number.isFinite(at)) prevAt = at;
  }
  return rows;
}

/** ScrollView scrollIntoView 需要合法 id：把冒号等非法字符换成短横线 */
export function chatAnchorId(bubbleId: string): string {
  return `chat-msg-${bubbleId.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
}

/** 回复引用块的展示文案与缩略图 mediaId */
export function replyQuoteOf(reply: GuestChatReplyPreview | null): {
  text: string;
  mediaId: string | null;
} | null {
  if (!reply) return null;
  if (reply.kind === "IMAGE") {
    return { text: "[图片]", mediaId: reply.mediaId ?? null };
  }
  return {
    text: guestChatPreview({ kind: "TEXT", content: reply.content ?? "" }),
    mediaId: null,
  };
}