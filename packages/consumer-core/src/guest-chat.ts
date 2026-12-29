import type {
  GuestChatKind,
  GuestChatMedia,
  GuestChatMessage,
  GuestChatState,
  TableSessionStatus,
} from "@restaurant/shared";
import { ERROR_CODES, GUEST_CHAT_CONTENT_MAX } from "@restaurant/shared/constants";
import type { GuestChatMediaAdapter, StorageAdapter } from "./adapters.js";
import { ConsumerApiError } from "./errors.js";

/**
 * 顾客桌台聊天的纯函数层（H5 / 小程序共用，无平台依赖）。
 * 消息合并、乐观更新、未读、lastSeenAt、媒体缓存都只在这里实现一次；
 * 会话状态机见 guest-chat-session.ts。
 */

/**
 * 本地发送状态：
 * - QUEUED：已保存在本机 outbox，等待网络恢复后自动发送（不阻塞继续输入）
 * - SENDING：请求在途（或图片上传中）
 * - SENT：服务端已落库
 * - FAILED：发送失败；失败原因见 failureReason，可点击重试
 */
export type GuestChatDelivery = "QUEUED" | "SENDING" | "SENT" | "FAILED";

/** 顾客聊天输入框上方的快捷语：H5 与小程序共用（点击只填入草稿，不自动发送） */
export const CONSUMER_CHAT_QUICK_CHIPS = [
  "麻烦加壶水",
  "帮忙拿点纸巾",
  "可以结账了吗",
  "有菜还没上",
] as const;

/**
 * 快捷语追加到当前草稿：
 * - 已有内容用中文逗号连接，保留用户已输入的文字；末尾已有标点或空白则不重复加逗号；
 * - 同一句已存在时不重复追加；
 * - 拼接后超过 maxLength 时返回原草稿，由页面提示字数上限。
 */
export function appendQuickChatDraft(
  current: string,
  chip: string,
  maxLength: number = GUEST_CHAT_CONTENT_MAX,
): string {
  const text = chip.trim();
  if (!text) return current;
  if (current.includes(text)) return current;
  if (!current.trim()) return text.slice(0, maxLength);
  const separator = /[，,。！？!?\s]$/.test(current) ? "" : "，";
  const next = `${current}${separator}${text}`;
  return next.length > maxLength ? current : next;
}

/** 失败原因：用于区分网络/限流/媒体/服务端错误，决定文案与是否自动重发 */
export type GuestChatFailureReason =
  | "NETWORK"
  | "RATE_LIMITED"
  | "MEDIA"
  | "INVALID"
  | "SERVER"
  | "CLOSED"
  | "DISABLED"
  | "UNKNOWN";

/** 界面消费的气泡：服务端消息 + 本地投递状态（只存在于客户端，不进契约） */
export interface GuestChatBubble extends GuestChatMessage {
  delivery: GuestChatDelivery;
  /** 失败原因（仅 FAILED 有值；本地状态，不进契约） */
  failureReason?: GuestChatFailureReason | null;
  /** 图片乐观项的本地预览 src（H5=objectURL / 小程序=tempFilePath）；服务端消息为 null */
  localPreview?: string | null;
  /** 图片乐观项仍在上传（尚无 mediaId），展示「上传中…」 */
  uploading?: boolean;
}

const LAST_SEEN_KEY_PREFIX = "consumer_chat_last_seen:";
const OUTBOX_KEY_PREFIX = "consumer_chat_outbox:";
const DRAFT_KEY_PREFIX = "consumer_chat_draft:";
/** 本机待发队列上限：避免异常情况下无限堆积占满 localStorage / 小程序存储 */
export const GUEST_CHAT_OUTBOX_MAX_ITEMS = 30;
const DEFAULT_MEDIA_CACHE_MAX = 60;
const PREVIEW_MAX_LEN = 40;
const PENDING_ID_PREFIX = "pending:";

/** 本桌聊天 lastSeenAt 存储键（按 sessionId 隔离） */
export function chatLastSeenKey(sessionId: string): string {
  return `${LAST_SEEN_KEY_PREFIX}${sessionId}`;
}

/** 本桌待发送 outbox 存储键（按 sessionId 隔离，只存文本与已上传 mediaId 的图片） */
export function chatOutboxKey(sessionId: string): string {
  return `${OUTBOX_KEY_PREFIX}${sessionId}`;
}

/** 本桌输入草稿存储键（按 sessionId 隔离，刷新/离开页面不丢已输入文字） */
export function chatDraftKey(sessionId: string): string {
  return `${DRAFT_KEY_PREFIX}${sessionId}`;
}

/** 读取输入草稿（无则空串；超长截断到 500 字） */
export function readGuestChatDraft(storage: StorageAdapter, sessionId: string): string {
  const raw = storage.getItem(chatDraftKey(sessionId));
  if (!raw) return "";
  return raw.slice(0, GUEST_CHAT_CONTENT_MAX);
}

/** 写入输入草稿；空串时删除键，避免残留 */
export function writeGuestChatDraft(
  storage: StorageAdapter,
  sessionId: string,
  value: string,
): void {
  const key = chatDraftKey(sessionId);
  if (!value) {
    storage.removeItem(key);
    return;
  }
  storage.setItem(key, value.slice(0, GUEST_CHAT_CONTENT_MAX));
}

/**
 * 幂等键：顾客 `c:` / 员工 `s:` 前缀 + 时间戳36 + 随机段。
 * 「同意图同 key、换意图换 key」——重试时必须复用调用方保存的旧 key，这里不会返回同一个值。
 */
export function createGuestClientMsgId(role: "GUEST" | "STAFF" = "GUEST"): string {
  const prefix = role === "GUEST" ? "c:" : "s:";
  let rand: string;
  const cryptoLike = (globalThis as { crypto?: { getRandomValues?: (arr: Uint8Array) => Uint8Array } })
    .crypto;
  if (cryptoLike?.getRandomValues) {
    const buf = new Uint8Array(6);
    cryptoLike.getRandomValues(buf);
    rand = Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
  } else {
    rand = Math.random().toString(16).slice(2, 14).padEnd(12, "0");
  }
  return `${prefix}${Date.now().toString(36)}:${rand}`;
}

/** 文本消息校验：trim 后 1..500，不合法返回 null */
export function normalizeGuestChatText(raw: string): string | null {
  const text = raw.trim();
  if (text.length < 1 || text.length > GUEST_CHAT_CONTENT_MAX) return null;
  return text;
}

/** OPEN 与 SETTLED（待清台）都算活跃；CLOSED / ABANDONED 关闭 */
export function isGuestChatActive(status: TableSessionStatus | string): boolean {
  return status === "OPEN" || status === "SETTLED";
}

/** 生成一条本地乐观气泡（GUEST 发送方、pending id、SENDING） */
export function buildOptimisticGuestBubble(input: {
  kind: GuestChatKind;
  content?: string | null;
  media?: GuestChatMedia | null;
  clientMsgId: string;
  createdAt: string;
  localPreview?: string | null;
  uploading?: boolean;
  delivery?: GuestChatDelivery;
  failureReason?: GuestChatFailureReason | null;
}): GuestChatBubble {
  return {
    id: `${PENDING_ID_PREFIX}${input.clientMsgId}`,
    senderType: "GUEST",
    senderName: null,
    senderRoles: [],
    kind: input.kind,
    content: input.content ?? null,
    media: input.media ?? null,
    replyTo: null,
    clientMsgId: input.clientMsgId,
    createdAt: input.createdAt,
    delivery: input.delivery ?? "SENDING",
    failureReason: input.failureReason ?? null,
    localPreview: input.localPreview ?? null,
    uploading: input.uploading ?? false,
  };
}

function compareBubbles(a: GuestChatBubble, b: GuestChatBubble): number {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

/**
 * 合并消息（幂等）：
 * - 服务端消息（无 delivery 或 delivery=SENT）按 `id` 去重，并替换同 `clientMsgId` 的本地乐观项（保留其本地预览）；
 * - 本地乐观项（SENDING/FAILED）按 `id` 保留；若已有同 `clientMsgId` 的服务端消息则跳过（避免过期重试冒出双气泡）；
 * - 结果按 (createdAt, id) 稳定升序（同一毫秒用 id 兜底）。
 */
export function mergeGuestChatBubbles(
  current: GuestChatBubble[],
  incoming: Array<GuestChatMessage | GuestChatBubble>,
): GuestChatBubble[] {
  const result = new Map<string, GuestChatBubble>();
  for (const bubble of current) result.set(bubble.id, bubble);

  for (const raw of incoming) {
    const delivery = (raw as GuestChatBubble).delivery;
    if (delivery && delivery !== "SENT") {
      const optimistic = raw as GuestChatBubble;
      const hasServerCopy = [...result.values()].some(
        (b) => b.id !== optimistic.id && b.clientMsgId === optimistic.clientMsgId && b.delivery === "SENT",
      );
      if (hasServerCopy) continue;
      result.set(optimistic.id, optimistic);
      continue;
    }
    // 服务端消息：找同 clientMsgId 的乐观项（携带本地预览），删掉后再写入服务端消息
    let carriedPreview: string | null = null;
    for (const [id, b] of result) {
      if (id !== raw.id && b.clientMsgId === raw.clientMsgId && b.delivery !== "SENT") {
        carriedPreview = b.localPreview ?? carriedPreview;
        result.delete(id);
      }
    }
    const server = raw as GuestChatMessage;
    result.set(server.id, {
      ...server,
      delivery: "SENT",
      failureReason: null,
      localPreview: carriedPreview,
      uploading: false,
    });
  }

  return [...result.values()].sort(compareBubbles);
}

/** 更新某条气泡的投递状态（按 clientMsgId，只影响本地未落库的气泡） */
export function markGuestBubble(
  bubbles: GuestChatBubble[],
  clientMsgId: string,
  delivery: GuestChatDelivery,
  failureReason?: GuestChatFailureReason | null,
): GuestChatBubble[] {
  return bubbles.map((b) => {
    if (b.clientMsgId !== clientMsgId || b.delivery === "SENT") return b;
    return {
      ...b,
      delivery,
      failureReason:
        delivery === "FAILED" ? (failureReason ?? b.failureReason ?? "UNKNOWN") : null,
      uploading: delivery === "SENDING" ? b.uploading : false,
    };
  });
}

/** 按 clientMsgId 局部修补一条本地气泡（如图片上传完成回填 media） */
export function updateGuestBubble(
  bubbles: GuestChatBubble[],
  clientMsgId: string,
  patch: Partial<
    Pick<GuestChatBubble, "media" | "uploading" | "delivery" | "localPreview" | "failureReason">
  >,
): GuestChatBubble[] {
  return bubbles.map((b) =>
    b.clientMsgId === clientMsgId && b.delivery !== "SENT" ? { ...b, ...patch } : b,
  );
}

/** 未读 = 晚于 lastSeenAt 的员工已落库消息数（顾客/系统消息不计） */
export function countUnreadStaffReplies(
  bubbles: GuestChatBubble[],
  lastSeenAt: string | null,
): number {
  let count = 0;
  for (const b of bubbles) {
    if (b.delivery !== "SENT" || b.senderType !== "STAFF") continue;
    if (lastSeenAt === null || b.createdAt > lastSeenAt) count += 1;
  }
  return count;
}

/** 最新一条员工回复（服务面板摘要 / 进入聊天页推进已读用） */
export function latestStaffReply(bubbles: GuestChatBubble[]): GuestChatBubble | null {
  let latest: GuestChatBubble | null = null;
  for (const b of bubbles) {
    if (b.delivery !== "SENT" || b.senderType !== "STAFF") continue;
    if (!latest || b.createdAt > latest.createdAt) latest = b;
  }
  return latest;
}

/** 线程列表/服务面板的一句预览：图片显示 [图片]，文本压成一行并截断 */
export function guestChatPreview(message: Pick<GuestChatMessage, "kind" | "content">): string {
  if (message.kind === "IMAGE") return "[图片]";
  const text = (message.content ?? "").replace(/\s+/g, " ").trim();
  if (text.length <= PREVIEW_MAX_LEN) return text;
  return `${text.slice(0, PREVIEW_MAX_LEN)}…`;
}

function parseIso(value: string | null): number | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

/** 读取某桌的 lastSeenAt（服务端消息时间口径；读不到返回 null） */
export function readChatLastSeen(storage: StorageAdapter, sessionId: string): string | null {
  const raw = storage.getItem(chatLastSeenKey(sessionId));
  if (!raw) return null;
  return parseIso(raw) === null ? null : raw;
}

/**
 * 写入 lastSeenAt：**只前进**。
 * 优先用服务端消息的 createdAt（不用本地 Date.now()，避免手机时钟偏差误算未读）。
 */
export function writeChatLastSeen(
  storage: StorageAdapter,
  sessionId: string,
  iso: string,
): string {
  const prev = readChatLastSeen(storage, sessionId);
  const nextMs = parseIso(iso);
  if (nextMs === null) return prev ?? "";
  const prevMs = parseIso(prev);
  if (prevMs !== null && prevMs >= nextMs) return prev as string;
  storage.setItem(chatLastSeenKey(sessionId), iso);
  return iso;
}

/** 聊天会话是否处于结束态（CLOSED/ABANDONED，或 canSend=false 且状态非活跃） */
export function isGuestChatClosed(state: Pick<GuestChatState, "status" | "canSend"> | null): boolean {
  if (!state) return false;
  return !isGuestChatActive(state.status) || !state.canSend;
}

/** 把发送/上传异常归类为界面可读的失败原因 */
export function classifyGuestChatFailure(err: unknown): GuestChatFailureReason {
  const code = err instanceof ConsumerApiError ? err.code : undefined;
  const status = err instanceof ConsumerApiError ? err.status : undefined;
  if (code === ERROR_CODES.GUEST_CHAT_SESSION_CLOSED) return "CLOSED";
  if (code === ERROR_CODES.STORE_INQUIRY_DISABLED) return "DISABLED";
  if (status === 0) return "NETWORK";
  if (code === ERROR_CODES.GUEST_CHAT_QUOTA_EXCEEDED || code === ERROR_CODES.RATE_LIMITED) {
    return "RATE_LIMITED";
  }
  if (code === ERROR_CODES.GUEST_CHAT_MEDIA_INVALID) return "MEDIA";
  if (code === ERROR_CODES.GUEST_CHAT_INVALID_REPLY || code === ERROR_CODES.VALIDATION_FAILED) {
    return "INVALID";
  }
  if (status !== undefined && status >= 500) return "SERVER";
  return "UNKNOWN";
}

/** 是否允许手动重试（关闭/内容非法不提供无效重试按钮） */
export function isRetryableGuestChatFailure(reason: GuestChatFailureReason): boolean {
  return reason !== "CLOSED" && reason !== "INVALID" && reason !== "DISABLED";
}

/** 是否允许自动重发（网络/服务端临时故障；限流、媒体格式、内容非法交给用户处理） */
export function isAutoRetryGuestChatFailure(reason: GuestChatFailureReason): boolean {
  return reason === "NETWORK" || reason === "SERVER" || reason === "UNKNOWN";
}

export interface GuestChatDeliveryHint {
  text: string;
  /** false 时展示为静态状态（发送中/等待网络/已关闭），不渲染可点击重试 */
  canRetry: boolean;
  tone: "muted" | "danger";
}

/**
 * 本人气泡的投递提示（H5 与小程序共用同一套文案）：
 * QUEUED=已保存在本机待发；SENDING=发送中/上传中；FAILED=展示具体失败原因并允许重试。
 */
export function guestChatDeliveryHint(
  bubble: GuestChatBubble,
  opts?: { closed?: boolean },
): GuestChatDeliveryHint | null {
  if (bubble.senderType !== "GUEST" || bubble.delivery === "SENT") return null;
  if (bubble.delivery === "SENDING") {
    return { text: bubble.uploading ? "上传中…" : "发送中…", canRetry: false, tone: "muted" };
  }
  if (bubble.delivery === "QUEUED") {
    const text =
      bubble.kind === "IMAGE" && !bubble.media?.id
        ? "等待网络，联网后自动上传"
        : "等待网络，联网后自动发送";
    return { text, canRetry: false, tone: "muted" };
  }
  const reason = bubble.failureReason ?? "UNKNOWN";
  if (opts?.closed || reason === "CLOSED") {
    return { text: "本桌已结束，消息未发送", canRetry: false, tone: "danger" };
  }
  const map: Record<GuestChatFailureReason, string> = {
    NETWORK: "网络异常，点击重试",
    RATE_LIMITED: "发送太频繁，稍后点击重试",
    MEDIA: "图片发送失败，点击重试",
    INVALID: "内容不符合要求，未发送",
    SERVER: "服务繁忙，点击重试",
    UNKNOWN: "发送失败，点击重试",
    CLOSED: "本桌已结束，消息未发送",
    DISABLED: "门店暂未开放在线咨询，未发送",
  };
  return {
    text: map[reason],
    canRetry: isRetryableGuestChatFailure(reason),
    tone: "danger",
  };
}

// ---------- 媒体（图片）可展示 src 缓存 ----------

export interface GuestChatMediaCache {
  /** 取可展示 src（带令牌）；同 id 并发只调一次适配器 */
  get(token: string, mediaId: string): Promise<string>;
  /** 同步读已缓存的 src（渲染时避免闪烁） */
  peek(mediaId: string): string | undefined;
  /** 清空缓存并通知适配器释放资源（H5 revokeObjectURL） */
  clear(): void;
  size(): number;
}

/**
 * 图片 src 缓存：上限 max 条（默认 60），超出按插入顺序淘汰最早一条并 release。
 * 失败不入缓存（下次可重试）。
 */
export function createGuestChatMediaCache(
  adapter: Pick<GuestChatMediaAdapter, "resolve" | "release">,
  options?: { max?: number },
): GuestChatMediaCache {
  const max = Math.max(1, options?.max ?? DEFAULT_MEDIA_CACHE_MAX);
  const resolved = new Map<string, string>();
  const inFlight = new Map<string, Promise<string>>();

  const evictOverflow = (): void => {
    while (resolved.size > max) {
      const oldest = resolved.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      const src = resolved.get(oldest);
      resolved.delete(oldest);
      if (src) adapter.release?.(src);
    }
  };

  return {
    get(token, mediaId) {
      const cached = resolved.get(mediaId);
      if (cached !== undefined) return Promise.resolve(cached);
      const pending = inFlight.get(mediaId);
      if (pending) return pending;
      const task = adapter
        .resolve(token, mediaId)
        .then((src) => {
          inFlight.delete(mediaId);
          resolved.set(mediaId, src);
          evictOverflow();
          return src;
        })
        .catch((err: unknown) => {
          inFlight.delete(mediaId);
          throw err;
        });
      inFlight.set(mediaId, task);
      return task;
    },
    peek(mediaId) {
      return resolved.get(mediaId);
    },
    clear() {
      for (const src of resolved.values()) adapter.release?.(src);
      resolved.clear();
      inFlight.clear();
    },
    size() {
      return resolved.size;
    },
  };
}