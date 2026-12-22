import type {
  GuestChatMessage,
  GuestChatSendInput,
  GuestChatState,
  TableSessionStatus,
} from "@restaurant/shared";
import {
  ERROR_CODES,
  GUEST_CHAT_PAGE_SIZE_DEFAULT,
  type ConsumerChatClosedEventPayload,
  type ConsumerChatMessageEventPayload,
} from "@restaurant/shared/constants";
import type { ConsumerApi } from "./api.js";
import type { StorageAdapter } from "./adapters.js";
import { ConsumerApiError, consumerErrorMessage } from "./errors.js";
import {
  buildOptimisticGuestBubble,
  countUnreadStaffReplies,
  createGuestChatMediaCache,
  createGuestClientMsgId,
  isGuestChatActive,
  isGuestChatClosed,
  markGuestBubble,
  mergeGuestChatBubbles,
  normalizeGuestChatText,
  readChatLastSeen,
  updateGuestBubble,
  writeChatLastSeen,
  type GuestChatBubble,
} from "./guest-chat.js";

/**
 * 顾客桌台聊天的会话控制器（框架无关：不依赖 Vue / React / Pinia / zustand）。
 *
 * 为什么放在 consumer-core：
 * - 乐观更新 / 重试 / 分页 / 关闭态 / 实时合并 / 未读是一套命令式列表状态机，
 *   放进 vue-query / react-query 的 infinite pages 用 setQueryData 维护非常别扭，且 H5 与小程序会各写一遍；
 * - 两端壳层只把它包成各自的响应式 store（H5: Pinia，小程序: zustand），共用同一份实现与单测。
 *
 * 设计依据：docs/design/2026-12-22-顾客扫码聊天与门店接待设计.md §6.1 / §7.3 / §8.2–8.4。
 */

export type GuestChatPhase = "idle" | "loading" | "ready" | "error";

/** 发送结果：供壳层决定 toast/提示，气泡状态已同步体现在快照里 */
export type GuestChatSendOutcome =
  | "SENT"
  | "FAILED"
  | "CLOSED"
  | "INVALID"
  | "DISABLED"
  | "NO_TOKEN";

export interface GuestChatSnapshot {
  phase: GuestChatPhase;
  /** 后端是否开启该能力；null = 尚未知；false = 只保留呼叫服务员 */
  enabled: boolean | null;
  state: GuestChatState | null;
  bubbles: GuestChatBubble[];
  hasMore: boolean;
  loadingOlder: boolean;
  /** 本桌已结束（CLOSED/ABANDONED 或 canSend=false）：隐藏输入区，只读展示已加载消息 */
  closed: boolean;
  /** 首屏/重连加载错误（用户可读文案）；有值时 phase === "error" */
  error: string | null;
  /** 最近已读水位（服务端消息 createdAt 口径，只前进，本地持久化） */
  lastSeenAt: string | null;
  /** 未读员工回复数 = 晚于 lastSeenAt 的 STAFF 消息数 */
  unreadCount: number;
}

export interface GuestChatControllerDeps {
  api: ConsumerApi;
  storage: StorageAdapter;
  /** 每次请求时现取令牌（令牌刷新后无需重建控制器） */
  getToken: () => string | null;
  sessionId: string;
  /** 测试可注入的时钟；默认 new Date().toISOString() */
  now?: () => string;
  /** 释放本地图片预览资源（H5 注入 URL.revokeObjectURL；小程序无需） */
  releaseMedia?: (src: string) => void;
}

export interface GuestChatController {
  getSnapshot(): GuestChatSnapshot;
  subscribe(listener: () => void): () => void;
  /** 首次进入本桌会话：GET 状态 → 活跃且有消息能力时拉最新一页 */
  start(): Promise<void>;
  /** 重连 / 回前台：重拉状态；仍活跃则合并最新一页，已关闭则切关闭态 */
  refreshState(): Promise<void>;
  /** 向上加载更早历史（before = 当前最早一条服务端消息的 createdAt） */
  loadOlder(): Promise<void>;
  sendText(raw: string): Promise<GuestChatSendOutcome>;
  sendImage(file: unknown, opts?: { localPreview?: string | null }): Promise<GuestChatSendOutcome>;
  /** 重试失败气泡：复用同一 clientMsgId；已拿到 mediaId 的图片只重发消息不重传 */
  retry(clientMsgId: string): Promise<GuestChatSendOutcome>;
  /** 进入聊天页并加载后调用：lastSeenAt 推进到最新员工消息时间并持久化 */
  markSeen(): void;
  onSocketMessage(payload: ConsumerChatMessageEventPayload): void;
  onSocketClosed(payload: ConsumerChatClosedEventPayload): void;
  /** 读取图片可展示 src（带缓存；H5=objectURL / 小程序=tempFilePath） */
  resolveMedia(mediaId: string): Promise<string>;
  peekMedia(mediaId: string): string | undefined;
  dispose(): void;
}

interface PendingPayload {
  kind: "TEXT" | "IMAGE";
  content?: string;
  mediaId?: string;
  localPreview?: string | null;
}

export function createGuestChatController(deps: GuestChatControllerDeps): GuestChatController {
  const { api, storage, getToken, sessionId } = deps;
  const nowIso = deps.now ?? (() => new Date().toISOString());

  const mediaCache = createGuestChatMediaCache({
    resolve: (token, mediaId) => api.resolveGuestChatMedia(token, mediaId),
    release: deps.releaseMedia,
  });

  const listeners = new Set<() => void>();
  let disposed = false;

  let phase: GuestChatPhase = "idle";
  let enabled: boolean | null = null;
  let state: GuestChatState | null = null;
  let bubbles: GuestChatBubble[] = [];
  let hasMore = false;
  let loadingOlder = false;
  let closed = false;
  let error: string | null = null;
  let lastSeenAt: string | null = readChatLastSeen(storage, sessionId);
  let startPromise: Promise<void> | null = null;

  /** 未落库消息的原文/文件：重试必须复用同一个 clientMsgId 与同一份 payload */
  const pending = new Map<string, PendingPayload>();
  const retryFiles = new Map<string, unknown>();

  let snapshot: GuestChatSnapshot = buildSnapshot();

  function buildSnapshot(): GuestChatSnapshot {
    return {
      phase,
      enabled,
      state,
      bubbles,
      hasMore,
      loadingOlder,
      closed,
      error,
      lastSeenAt,
      unreadCount: countUnreadStaffReplies(bubbles, lastSeenAt),
    };
  }

  function emit(): void {
    if (disposed) return;
    snapshot = buildSnapshot();
    for (const listener of [...listeners]) listener();
  }

  function readable(err: unknown): string {
    return consumerErrorMessage(
      err instanceof ConsumerApiError ? err.code : undefined,
      err instanceof Error ? err.message : undefined,
    );
  }

  function isClosedError(err: unknown): boolean {
    return (
      err instanceof ConsumerApiError && err.code === ERROR_CODES.GUEST_CHAT_SESSION_CLOSED
    );
  }

  /** 切关闭态：锁定发送，把还在途的乐观气泡标失败（重试会被 closed 拦下） */
  function markClosed(status: TableSessionStatus, closedAt: string): void {
    closed = true;
    if (enabled === null) enabled = true;
    if (state) {
      state = { ...state, status, canSend: false, closedAt: state.closedAt ?? closedAt };
    }
    bubbles = bubbles.map((b) =>
      b.delivery === "SENDING" ? { ...b, delivery: "FAILED", uploading: false } : b,
    );
  }

  async function reloadLatest(token: string): Promise<void> {
    const page = await api.listGuestChatMessages(token, {
      limit: GUEST_CHAT_PAGE_SIZE_DEFAULT,
    });
    bubbles = mergeGuestChatBubbles(bubbles, page.messages);
    hasMore = page.hasMore || hasMore;
  }

  async function start(): Promise<void> {
    if (startPromise) return startPromise;
    const task = (async () => {
      const token = getToken();
      if (!token) {
        phase = "ready";
        enabled = false;
        error = null;
        emit();
        return;
      }
      if (phase !== "ready") {
        phase = "loading";
        error = null;
        emit();
      }
      try {
        const st = await api.getGuestChat(token);
        state = st;
        enabled = st.enabled;
        closed = st.enabled && isGuestChatClosed(st);
        if (st.enabled && !closed) {
          await reloadLatest(token);
        }
        error = null;
        phase = "ready";
      } catch (err) {
        if (isClosedError(err)) {
          closed = true;
          error = null;
          phase = "ready";
        } else if (
          err instanceof ConsumerApiError &&
          (err.status === 404 || err.status === 403)
        ) {
          // 后端未上线 / 门店未开启该能力：优雅降级为「只保留呼叫服务员」，不进入错误页
          enabled = false;
          closed = false;
          error = null;
          phase = "ready";
        } else {
          error = readable(err);
          phase = "error";
        }
      } finally {
        startPromise = null;
        emit();
      }
    })();
    startPromise = task;
    return task;
  }

  async function refreshState(): Promise<void> {
    if (disposed) return;
    const token = getToken();
    if (!token) return;
    try {
      const st = await api.getGuestChat(token);
      state = st;
      enabled = st.enabled;
      if (st.enabled && isGuestChatClosed(st)) {
        markClosed(st.status, st.closedAt ?? nowIso());
        emit();
        return;
      }
      if (st.enabled && isGuestChatActive(st.status)) {
        closed = false;
        error = null;
        phase = "ready";
        await reloadLatest(token);
      }
      emit();
    } catch (err) {
      if (isClosedError(err)) {
        markClosed("CLOSED", nowIso());
        emit();
      }
      // 其余错误保持现状（断线兜底由壳层提示），不打断已加载的聊天
    }
  }

  async function loadOlder(): Promise<void> {
    if (disposed || loadingOlder || !hasMore || closed) return;
    const token = getToken();
    if (!token) return;
    const oldestServer = bubbles.find((b) => b.delivery === "SENT");
    if (!oldestServer) {
      hasMore = false;
      emit();
      return;
    }
    loadingOlder = true;
    emit();
    try {
      const page = await api.listGuestChatMessages(token, {
        before: oldestServer.createdAt,
        limit: GUEST_CHAT_PAGE_SIZE_DEFAULT,
      });
      bubbles = mergeGuestChatBubbles(bubbles, page.messages);
      hasMore = page.hasMore;
    } catch (err) {
      if (isClosedError(err)) {
        markClosed(state && !isGuestChatActive(state.status) ? state.status : "CLOSED", nowIso());
      }
      // 加载更早失败：保留 hasMore=true，用户可再次点击重试
    } finally {
      loadingOlder = false;
      emit();
    }
  }

  /** 图片乐观项上传（成功回填 media；失败标 FAILED，重试会再次调用） */
  async function uploadForPending(clientMsgId: string): Promise<boolean> {
    const payload = pending.get(clientMsgId);
    const file = retryFiles.get(clientMsgId);
    const token = getToken();
    if (!payload || payload.kind !== "IMAGE" || !file || !token) {
      bubbles = updateGuestBubble(bubbles, clientMsgId, { uploading: false, delivery: "FAILED" });
      emit();
      return false;
    }
    try {
      const up = await api.uploadGuestChatMedia(token, file);
      pending.set(clientMsgId, { ...payload, mediaId: up.mediaId });
      bubbles = updateGuestBubble(bubbles, clientMsgId, {
        media: { id: up.mediaId, mime: up.mime, width: up.width, height: up.height },
        uploading: false,
      });
      emit();
      return true;
    } catch {
      bubbles = updateGuestBubble(bubbles, clientMsgId, { uploading: false, delivery: "FAILED" });
      emit();
      return false;
    }
  }

  async function deliverPending(clientMsgId: string): Promise<GuestChatSendOutcome> {
    if (closed) return "CLOSED";
    let payload = pending.get(clientMsgId);
    if (!payload) return "FAILED";
    const token = getToken();
    if (!token) return "NO_TOKEN";

    if (payload.kind === "IMAGE" && !payload.mediaId) {
      const uploaded = await uploadForPending(clientMsgId);
      if (!uploaded) return closed ? "CLOSED" : "FAILED";
      if (closed) return "CLOSED";
      payload = pending.get(clientMsgId);
      if (!payload?.mediaId) return "FAILED";
    }

    bubbles = markGuestBubble(bubbles, clientMsgId, "SENDING");
    emit();
    try {
      const input: GuestChatSendInput =
        payload.kind === "TEXT"
          ? { kind: "TEXT", content: payload.content, clientMsgId }
          : { kind: "IMAGE", mediaId: payload.mediaId, clientMsgId };
      const res: GuestChatMessage = await api.sendGuestChatMessage(token, input);
      pending.delete(clientMsgId);
      retryFiles.delete(clientMsgId);
      bubbles = mergeGuestChatBubbles(bubbles, [res]);
      emit();
      return "SENT";
    } catch (err) {
      bubbles = markGuestBubble(bubbles, clientMsgId, "FAILED");
      if (isClosedError(err)) {
        markClosed(state && !isGuestChatActive(state.status) ? state.status : "CLOSED", nowIso());
        emit();
        return "CLOSED";
      }
      emit();
      return "FAILED";
    }
  }

  async function sendText(raw: string): Promise<GuestChatSendOutcome> {
    const text = normalizeGuestChatText(raw);
    if (text === null) return "INVALID";
    if (closed) return "CLOSED";
    if (!getToken()) return "NO_TOKEN";
    if (enabled === false) return "DISABLED";
    const clientMsgId = createGuestClientMsgId("GUEST");
    pending.set(clientMsgId, { kind: "TEXT", content: text });
    bubbles = mergeGuestChatBubbles(bubbles, [
      buildOptimisticGuestBubble({ kind: "TEXT", content: text, clientMsgId, createdAt: nowIso() }),
    ]);
    emit();
    return deliverPending(clientMsgId);
  }

  async function sendImage(
    file: unknown,
    opts?: { localPreview?: string | null },
  ): Promise<GuestChatSendOutcome> {
    if (closed) return "CLOSED";
    if (!getToken()) return "NO_TOKEN";
    if (enabled === false || !api.supportsGuestChatMedia) return "DISABLED";
    const clientMsgId = createGuestClientMsgId("GUEST");
    const localPreview = opts?.localPreview ?? null;
    pending.set(clientMsgId, { kind: "IMAGE", localPreview });
    retryFiles.set(clientMsgId, file);
    bubbles = mergeGuestChatBubbles(bubbles, [
      buildOptimisticGuestBubble({
        kind: "IMAGE",
        clientMsgId,
        createdAt: nowIso(),
        localPreview,
        uploading: true,
      }),
    ]);
    emit();
    return deliverPending(clientMsgId);
  }

  async function retry(clientMsgId: string): Promise<GuestChatSendOutcome> {
    if (closed) return "CLOSED";
    const payload = pending.get(clientMsgId);
    if (!payload) return "FAILED";
    if (payload.kind === "IMAGE" && !payload.mediaId) {
      bubbles = updateGuestBubble(bubbles, clientMsgId, { delivery: "SENDING", uploading: true });
      emit();
    }
    return deliverPending(clientMsgId);
  }

  function markSeen(): void {
    for (const b of bubbles) {
      if (b.delivery !== "SENT" || b.senderType !== "STAFF") continue;
      if (lastSeenAt === null || b.createdAt > lastSeenAt) {
        lastSeenAt = writeChatLastSeen(storage, sessionId, b.createdAt);
      }
    }
    emit();
  }

  function onSocketMessage(payload: ConsumerChatMessageEventPayload): void {
    if (disposed || payload.sessionId !== sessionId || !payload.message) return;
    if (closed) return;
    bubbles = mergeGuestChatBubbles(bubbles, [
      payload.message as unknown as GuestChatMessage,
    ]);
    emit();
  }

  function onSocketClosed(payload: ConsumerChatClosedEventPayload): void {
    if (disposed || payload.sessionId !== sessionId) return;
    markClosed(payload.status, payload.closedAt || nowIso());
    emit();
  }

  async function resolveMedia(mediaId: string): Promise<string> {
    const token = getToken();
    if (!token) {
      throw new ConsumerApiError(
        consumerErrorMessage(ERROR_CODES.UNAUTHORIZED),
        ERROR_CODES.UNAUTHORIZED,
        401,
      );
    }
    return mediaCache.get(token, mediaId);
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start,
    refreshState,
    loadOlder,
    sendText,
    sendImage,
    retry,
    markSeen,
    onSocketMessage,
    onSocketClosed,
    resolveMedia,
    peekMedia: (mediaId) => mediaCache.peek(mediaId),
    dispose() {
      disposed = true;
      listeners.clear();
      pending.clear();
      retryFiles.clear();
      mediaCache.clear();
    },
  };
}