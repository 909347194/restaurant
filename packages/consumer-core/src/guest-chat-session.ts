import type {
  GuestChatMedia,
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
  GUEST_CHAT_OUTBOX_MAX_ITEMS,
  buildOptimisticGuestBubble,
  chatDraftKey,
  chatOutboxKey,
  classifyGuestChatFailure,
  countUnreadStaffReplies,
  createGuestChatMediaCache,
  createGuestClientMsgId,
  isAutoRetryGuestChatFailure,
  isGuestChatActive,
  isGuestChatClosed,
  markGuestBubble,
  mergeGuestChatBubbles,
  normalizeGuestChatText,
  readChatLastSeen,
  readGuestChatDraft,
  updateGuestBubble,
  writeChatLastSeen,
  writeGuestChatDraft,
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
  | "QUEUED"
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
  /** 壳层上报的当前网络状态；false 时发送先进入本机 outbox，不发起无谓请求 */
  online: boolean;
  /** 本机待发（QUEUED）气泡数，用于顶部提示条 */
  queuedCount: number;
}

export interface GuestChatControllerDeps {
  api: ConsumerApi;
  storage: StorageAdapter;
  /** 每次请求时现取令牌（令牌刷新后无需重建控制器） */
  getToken: () => string | null;
  sessionId: string;
  /** 线程类型：TABLE=扫码桌会话（默认），STORE=门店咨询（复用同一套状态机，走 store-chat 接口） */
  chatKind?: "TABLE" | "STORE";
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
  /** 向上加载更早历史（beforeSeq = 当前最早一条服务端消息的 seq） */
  loadOlder(): Promise<void>;
  /** opts.clientMsgId 用于业务固定消息（如通知上菜）：同 key 幂等复用，重复调用不会重复发气泡 */
  sendText(raw: string, opts?: { clientMsgId?: string }): Promise<GuestChatSendOutcome>;
  sendImage(file: unknown, opts?: { localPreview?: string | null }): Promise<GuestChatSendOutcome>;
  /** 重试失败气泡：复用同一 clientMsgId；已拿到 mediaId 的图片只重发消息不重传 */
  retry(clientMsgId: string): Promise<GuestChatSendOutcome>;
  /**
   * 按顺序自动发送本机 outbox 中的待发/可自动重试消息（网络恢复、重连、回前台时调用）。
   * 返回本次成功发出的条数；重复调用复用同一个在途任务。
   */
  flushPending(): Promise<number>;
  /** 壳层监听网络状态后上报；false→true 时自动 flushPending()，并把网络失败的气泡转回待发送 */
  setOnline(online: boolean): Promise<number>;
  /** 输入草稿持久化（刷新/退出页面不丢已输入文字） */
  readDraft(): string;
  saveDraft(raw: string): void;
  clearDraft(): void;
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
  /** 已上传图片的元数据；刷新恢复后可直接用 mediaId 重发消息 */
  media?: GuestChatMedia | null;
  localPreview?: string | null;
}

interface PersistedOutboxItem {
  clientMsgId: string;
  kind: "TEXT" | "IMAGE";
  content?: string;
  media?: GuestChatMedia | null;
  createdAt: string;
}

export function createGuestChatController(deps: GuestChatControllerDeps): GuestChatController {
  const { api, storage, getToken, sessionId } = deps;
  const storeMode = deps.chatKind === "STORE";
  const nowIso = deps.now ?? (() => new Date().toISOString());
  const chatApi = {
    getState: (token: string) =>
      storeMode ? api.getStoreInquiryChat(token) : api.getGuestChat(token),
    listMessages: (token: string, query: { beforeSeq?: number; limit?: number }) =>
      storeMode
        ? api.listStoreInquiryMessages(token, query)
        : api.listGuestChatMessages(token, query),
    sendMessage: (token: string, input: GuestChatSendInput) =>
      storeMode
        ? api.sendStoreInquiryMessage(token, input)
        : api.sendGuestChatMessage(token, input),
    uploadMedia: (token: string, file: unknown) =>
      storeMode ? api.uploadStoreInquiryMedia(token, file) : api.uploadGuestChatMedia(token, file),
    resolveMedia: (token: string, mediaId: string) =>
      storeMode
        ? api.resolveStoreInquiryMedia(token, mediaId)
        : api.resolveGuestChatMedia(token, mediaId),
    supportsMedia: () => (storeMode ? api.supportsStoreInquiryMedia : api.supportsGuestChatMedia),
  };

  const mediaCache = createGuestChatMediaCache({
    resolve: (token, mediaId) => chatApi.resolveMedia(token, mediaId),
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
  let online = true;
  let flushPromise: Promise<number> | null = null;
  /** 投递串行队列：同一个人连发的多条消息按创建顺序到达；首条立即起跑，重试不会插队 */
  let deliveryBusy = false;
  const deliveryQueue: Array<{
    clientMsgId: string;
    resolve: (outcome: GuestChatSendOutcome) => void;
  }> = [];

  /** 未落库消息的原文/文件：重试必须复用同一个 clientMsgId 与同一份 payload */
  const pending = new Map<string, PendingPayload>();
  const retryFiles = new Map<string, unknown>();

  restoreOutbox();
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
      online,
      queuedCount: bubbles.filter((b) => b.delivery === "QUEUED").length,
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

  function isChatDisabled(): boolean {
    return enabled === false;
  }

  function isInquiryDisabledError(err: unknown): boolean {
    return (
      err instanceof ConsumerApiError && err.code === ERROR_CODES.STORE_INQUIRY_DISABLED
    );
  }

  /** 门店关闭「联系门店」：立即锁定输入区，把未发出的本机气泡标为不可重试的禁用态 */
  function markInquiryDisabled(): void {
    enabled = false;
    closed = false;
    if (state) {
      state = { ...state, status: "CLOSED", canSend: false };
    }
    bubbles = bubbles.map((b) => {
      if (b.delivery === "SENT") return b;
      if (b.delivery === "FAILED" && b.failureReason && b.failureReason !== "CLOSED") return b;
      return { ...b, delivery: "FAILED", failureReason: "DISABLED", uploading: false };
    });
    pending.clear();
    retryFiles.clear();
    persistOutbox();
    emit();
  }

  /** 切关闭态：锁定发送，把还在途/待发的乐观气泡标失败并清空 outbox（重试会被 closed 拦下） */
  function markClosed(status: TableSessionStatus, closedAt: string): void {
    closed = true;
    if (enabled === null) enabled = true;
    if (state) {
      state = { ...state, status, canSend: false, closedAt: state.closedAt ?? closedAt };
    }
    bubbles = bubbles.map((b) => {
      if (b.delivery === "SENT") return b;
      if (b.delivery === "FAILED" && b.failureReason && b.failureReason !== "CLOSED") return b;
      return { ...b, delivery: "FAILED", failureReason: "CLOSED", uploading: false };
    });
    pending.clear();
    retryFiles.clear();
    persistOutbox();
  }

  // ---------- 本机 outbox / 草稿持久化（刷新、弱网、切后台恢复） ----------

  function persistOutbox(): void {
    const key = chatOutboxKey(sessionId);
    const items: PersistedOutboxItem[] = [];
    for (const bubble of bubbles) {
      if (bubble.delivery === "SENT") continue;
      const payload = pending.get(bubble.clientMsgId);
      if (!payload) continue;
      // 未上传成功的图片只有本地临时文件，无法跨刷新恢复：仅保留文本与已拿到 mediaId 的图片
      if (payload.kind === "IMAGE" && !payload.mediaId) continue;
      items.push({
        clientMsgId: bubble.clientMsgId,
        kind: payload.kind,
        content: payload.content,
        media:
          payload.kind === "IMAGE"
            ? (payload.media ?? bubble.media ?? { id: payload.mediaId!, mime: "image/png", width: null, height: null })
            : null,
        createdAt: bubble.createdAt,
      });
    }
    if (items.length === 0) {
      storage.removeItem(key);
      return;
    }
    try {
      storage.setItem(key, JSON.stringify(items.slice(-GUEST_CHAT_OUTBOX_MAX_ITEMS)));
    } catch {
      // 存储不可用/配额满：降级为仅本页内存 outbox，不阻断聊天
    }
  }

  /** 启动时恢复上次未发出的消息（按原 clientMsgId 排队，等服务可用后自动发送） */
  function restoreOutbox(): void {
    const raw = storage.getItem(chatOutboxKey(sessionId));
    if (!raw) return;
    let list: unknown;
    try {
      list = JSON.parse(raw);
    } catch {
      storage.removeItem(chatOutboxKey(sessionId));
      return;
    }
    if (!Array.isArray(list)) {
      storage.removeItem(chatOutboxKey(sessionId));
      return;
    }
    for (const item of list.slice(-GUEST_CHAT_OUTBOX_MAX_ITEMS)) {
      if (!item || typeof item !== "object") continue;
      const rawItem = item as Partial<PersistedOutboxItem>;
      const clientMsgId = typeof rawItem.clientMsgId === "string" ? rawItem.clientMsgId : "";
      if (!clientMsgId || pending.has(clientMsgId)) continue;
      const createdAt =
        typeof rawItem.createdAt === "string" && !Number.isNaN(Date.parse(rawItem.createdAt))
          ? rawItem.createdAt
          : nowIso();
      if (rawItem.kind === "TEXT") {
        const content = normalizeGuestChatText(String(rawItem.content ?? ""));
        if (!content) continue;
        pending.set(clientMsgId, { kind: "TEXT", content });
        bubbles = mergeGuestChatBubbles(bubbles, [
          buildOptimisticGuestBubble({
            kind: "TEXT",
            content,
            clientMsgId,
            createdAt,
            delivery: "QUEUED",
          }),
        ]);
      } else if (rawItem.kind === "IMAGE") {
        const media = rawItem.media;
        if (!media || typeof media.id !== "string" || !media.id) continue;
        pending.set(clientMsgId, { kind: "IMAGE", mediaId: media.id, media });
        bubbles = mergeGuestChatBubbles(bubbles, [
          buildOptimisticGuestBubble({
            kind: "IMAGE",
            media,
            clientMsgId,
            createdAt,
            delivery: "QUEUED",
          }),
        ]);
      }
    }
  }

  /** 服务端历史里已存在同 clientMsgId 的消息时，清掉 outbox 中同 key（避免重复重发/残留） */
  function pruneOutbox(): void {
    let changed = false;
    for (const clientMsgId of [...pending.keys()]) {
      const hasServerCopy = bubbles.some(
        (b) => b.clientMsgId === clientMsgId && b.delivery === "SENT",
      );
      if (hasServerCopy) {
        pending.delete(clientMsgId);
        retryFiles.delete(clientMsgId);
        changed = true;
      }
    }
    if (changed) persistOutbox();
  }

  async function reloadLatest(token: string): Promise<void> {
    const page = await chatApi.listMessages(token, {
      limit: GUEST_CHAT_PAGE_SIZE_DEFAULT,
    });
    bubbles = mergeGuestChatBubbles(bubbles, page.messages);
    hasMore = page.hasMore || hasMore;
    pruneOutbox();
  }

  async function start(): Promise<void> {
    if (disposed) return;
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
        const st = await chatApi.getState(token);
        if (disposed) return;
        state = st;
        enabled = st.enabled;
        closed = st.enabled && isGuestChatClosed(st);
        if (st.enabled && !closed) {
          await reloadLatest(token);
          if (disposed) return;
        }
        error = null;
        phase = "ready";
        if (st.enabled && !closed && pending.size > 0) {
          // 不阻塞首屏：先进入 ready，已恢复的 outbox 在后台按顺序自动发送
          void flushPending();
        }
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
      const st = await chatApi.getState(token);
      if (disposed) return;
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
        if (disposed) return;
        emit();
        if (pending.size > 0) void flushPending();
        return;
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
    const oldestSeq = oldestServer.seq;
    if (typeof oldestSeq !== "number" || oldestSeq <= 0) {
      hasMore = false;
      emit();
      return;
    }
    loadingOlder = true;
    emit();
    try {
      const page = await chatApi.listMessages(token, {
        beforeSeq: oldestSeq,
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

  /** 图片乐观项上传（成功回填 media 并写 outbox；失败按原因标 FAILED，重试时再次调用） */
  async function uploadForPending(clientMsgId: string): Promise<boolean> {
    const payload = pending.get(clientMsgId);
    const file = retryFiles.get(clientMsgId);
    const token = getToken();
    if (!payload || payload.kind !== "IMAGE" || !file || !token) {
      bubbles = updateGuestBubble(bubbles, clientMsgId, {
        uploading: false,
        delivery: "FAILED",
        failureReason: "MEDIA",
      });
      emit();
      return false;
    }
    try {
      const up = await chatApi.uploadMedia(token, file);
      // 上传期间会话被关闭/清空：不要复活 pending，也不要覆盖已清掉的 outbox
      if (closed || !pending.has(clientMsgId)) return false;
      const media: GuestChatMedia = {
        id: up.mediaId,
        mime: up.mime,
        width: up.width,
        height: up.height,
      };
      pending.set(clientMsgId, { ...payload, mediaId: up.mediaId, media });
      bubbles = updateGuestBubble(bubbles, clientMsgId, {
        media,
        uploading: false,
        failureReason: null,
      });
      // 图片已上传成功：即便下一条文本消息发送失败，刷新后也能凭 mediaId 恢复并补发
      persistOutbox();
      emit();
      return true;
    } catch (err) {
      if (isClosedError(err)) {
        markClosed(state && !isGuestChatActive(state.status) ? state.status : "CLOSED", nowIso());
        emit();
        return false;
      }
      if (isInquiryDisabledError(err)) {
        markInquiryDisabled();
        return false;
      }
      const reason = classifyGuestChatFailure(err);
      bubbles = updateGuestBubble(bubbles, clientMsgId, {
        uploading: false,
        delivery: online ? "FAILED" : "QUEUED",
        failureReason: online ? reason : null,
      });
      persistOutbox();
      emit();
      return false;
    }
  }

  /** 把气泡标回 QUEUED 并持久化（离线发送 / 离线重试时走这里，不发网络请求） */
  function markQueued(clientMsgId: string): void {
    bubbles = markGuestBubble(bubbles, clientMsgId, "QUEUED");
    persistOutbox();
    emit();
  }

  /** 投递串行：首条同步起跑（保持乐观气泡立刻进入发送中）；后续排队，避免乱序与并发重复 */
  function enqueueDelivery(clientMsgId: string): Promise<GuestChatSendOutcome> {
    return new Promise((resolve) => {
      deliveryQueue.push({ clientMsgId, resolve });
      void pumpDelivery();
    });
  }

  async function pumpDelivery(): Promise<void> {
    if (deliveryBusy) return;
    deliveryBusy = true;
    try {
      while (deliveryQueue.length > 0) {
        const item = deliveryQueue.shift()!;
        let outcome: GuestChatSendOutcome = "FAILED";
        try {
          outcome = await deliverPending(item.clientMsgId);
        } catch {
          outcome = "FAILED";
        }
        item.resolve(outcome);
      }
    } finally {
      deliveryBusy = false;
      if (deliveryQueue.length > 0) void pumpDelivery();
    }
  }

  async function deliverPending(clientMsgId: string): Promise<GuestChatSendOutcome> {
    if (closed) return "CLOSED";
    if (isChatDisabled()) {
      if (pending.has(clientMsgId)) {
        bubbles = markGuestBubble(bubbles, clientMsgId, "FAILED", "DISABLED");
        pending.delete(clientMsgId);
        retryFiles.delete(clientMsgId);
        persistOutbox();
        emit();
      }
      return "DISABLED";
    }
    if (!online) {
      markQueued(clientMsgId);
      return "QUEUED";
    }
    let payload = pending.get(clientMsgId);
    if (!payload) {
      const existing = bubbles.find((b) => b.clientMsgId === clientMsgId && b.delivery === "SENT");
      return existing ? "SENT" : "FAILED";
    }
    const token = getToken();
    if (!token) {
      bubbles = markGuestBubble(bubbles, clientMsgId, "FAILED", "UNKNOWN");
      persistOutbox();
      emit();
      return "NO_TOKEN";
    }

    if (payload.kind === "IMAGE" && !payload.mediaId) {
      bubbles = updateGuestBubble(bubbles, clientMsgId, {
        delivery: "SENDING",
        uploading: true,
        failureReason: null,
      });
      emit();
      const uploaded = await uploadForPending(clientMsgId);
      if (!uploaded) {
        if (closed) return "CLOSED";
        if (isChatDisabled()) return "DISABLED";
        return online ? "FAILED" : "QUEUED";
      }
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
      const res: GuestChatMessage = await chatApi.sendMessage(token, input);
      pending.delete(clientMsgId);
      retryFiles.delete(clientMsgId);
      persistOutbox();
      bubbles = mergeGuestChatBubbles(bubbles, [res]);
      emit();
      return "SENT";
    } catch (err) {
      if (isClosedError(err)) {
        markClosed(state && !isGuestChatActive(state.status) ? state.status : "CLOSED", nowIso());
        emit();
        return "CLOSED";
      }
      if (isInquiryDisabledError(err)) {
        markInquiryDisabled();
        return "DISABLED";
      }
      const reason = classifyGuestChatFailure(err);
      bubbles = markGuestBubble(
        bubbles,
        clientMsgId,
        online ? "FAILED" : "QUEUED",
        online ? reason : null,
      );
      persistOutbox();
      emit();
      return online ? "FAILED" : "QUEUED";
    }
  }

  async function sendText(raw: string, opts?: { clientMsgId?: string }): Promise<GuestChatSendOutcome> {
    const text = normalizeGuestChatText(raw);
    if (text === null) return "INVALID";
    if (closed) return "CLOSED";
    if (!getToken()) return "NO_TOKEN";
    if (enabled === false) return "DISABLED";
    const clientMsgId = opts?.clientMsgId?.trim() || createGuestClientMsgId("GUEST");
    const existing = bubbles.find((b) => b.clientMsgId === clientMsgId);
    if (existing?.delivery === "SENT") return "SENT";
    if (pending.has(clientMsgId)) return retry(clientMsgId);
    pending.set(clientMsgId, { kind: "TEXT", content: text });
    bubbles = mergeGuestChatBubbles(bubbles, [
      buildOptimisticGuestBubble({
        kind: "TEXT",
        content: text,
        clientMsgId,
        createdAt: nowIso(),
        delivery: online ? "SENDING" : "QUEUED",
      }),
    ]);
    // 文本很小：立即落本机 outbox，请求在途时刷新也不会丢
    persistOutbox();
    emit();
    if (!online) return "QUEUED";
    return enqueueDelivery(clientMsgId);
  }

  async function sendImage(
    file: unknown,
    opts?: { localPreview?: string | null },
  ): Promise<GuestChatSendOutcome> {
    if (closed) return "CLOSED";
    if (!getToken()) return "NO_TOKEN";
    if (enabled === false || !chatApi.supportsMedia()) return "DISABLED";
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
        uploading: online,
        delivery: online ? "SENDING" : "QUEUED",
      }),
    ]);
    emit();
    if (!online) return "QUEUED";
    return enqueueDelivery(clientMsgId);
  }

  async function retry(clientMsgId: string): Promise<GuestChatSendOutcome> {
    if (closed) return "CLOSED";
    if (!pending.has(clientMsgId)) {
      const existing = bubbles.find((b) => b.clientMsgId === clientMsgId);
      return existing?.delivery === "SENT" ? "SENT" : "FAILED";
    }
    if (!online) {
      markQueued(clientMsgId);
      return "QUEUED";
    }
    return enqueueDelivery(clientMsgId);
  }

  /**
   * 按顺序补发本机 outbox：只处理 QUEUED 或可自动重试的临时失败（网络/服务端/未知）。
   * 限流、媒体格式、内容非法、已关闭不自动重发，保留给用户处理。
   */
  function flushPending(): Promise<number> {
    if (disposed || closed || !online) return Promise.resolve(0);
    if (flushPromise) return flushPromise;
    const task: Promise<number> = (async () => {
      let sent = 0;
      const ids: string[] = [];
      for (const b of bubbles) {
        if (b.senderType !== "GUEST" || !b.clientMsgId || !pending.has(b.clientMsgId)) continue;
        if (b.delivery === "QUEUED") ids.push(b.clientMsgId);
        else if (
          b.delivery === "FAILED" &&
          b.failureReason &&
          isAutoRetryGuestChatFailure(b.failureReason)
        ) {
          ids.push(b.clientMsgId);
        }
      }
      for (const id of [...new Set(ids)]) {
        if (closed || !online) break;
        const current = bubbles.find((b) => b.clientMsgId === id);
        if (!current || current.delivery === "SENT" || current.delivery === "SENDING") continue;
        if (
          current.delivery === "FAILED" &&
          !(current.failureReason && isAutoRetryGuestChatFailure(current.failureReason))
        ) {
          continue;
        }
        const outcome = await enqueueDelivery(id);
        if (outcome === "SENT") sent += 1;
        else break; // 失败/离线/已关闭：停止本轮，避免对同一断网继续打后续消息
      }
      return sent;
    })().finally(() => {
      if (flushPromise === task) flushPromise = null;
    });
    flushPromise = task;
    return task;
  }

  function setOnline(next: boolean): Promise<number> {
    if (disposed) return Promise.resolve(0);
    const changed = online !== next;
    online = next;
    if (changed && !online) {
      // 已经因网络失败的消息转为待发送；网络恢复后自动补发
      bubbles = bubbles.map((b) =>
        b.senderType === "GUEST" && b.delivery === "FAILED" && b.failureReason === "NETWORK"
          ? { ...b, delivery: "QUEUED", failureReason: null, uploading: false }
          : b,
      );
      persistOutbox();
      emit();
      return Promise.resolve(0);
    }
    if (changed) emit();
    // 只有已知会话状态且处于 ready 才补发：首启由 start 拉完状态后负责触发，避免对已关闭桌台误发
    if (!online || closed || enabled === false || phase !== "ready") return Promise.resolve(0);
    return flushPending();
  }

  function readDraft(): string {
    return readGuestChatDraft(storage, sessionId);
  }

  function saveDraft(raw: string): void {
    writeGuestChatDraft(storage, sessionId, raw);
  }

  function clearDraft(): void {
    storage.removeItem(chatDraftKey(sessionId));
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
    pruneOutbox();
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
    flushPending,
    setOnline,
    readDraft,
    saveDraft,
    clearDraft,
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