import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ScrollView, Text, View } from "@tarojs/components";
import Taro, { useDidShow } from "@tarojs/taro";

import {
  CONSUMER_CHAT_QUICK_CHIPS,
  appendQuickChatDraft,
  type GuestChatSendOutcome,
} from "@restaurant/consumer-core";
import { GUEST_CHAT_CONTENT_MAX } from "@restaurant/shared/constants";

import { useGuestSession, useSessionQueries } from "@/modules/session/use-session-queries";
import type { SessionRealtimeEvent } from "@/modules/session/use-session-realtime";
import { useGuestChatController } from "@/modules/session/use-guest-chat";

import { toast } from "@/shared/lib/toast";
import { PageRoot } from "@/shared/ui/page-root";
import { ErrorView, LoadingView } from "@/shared/ui/states";
import { useGuestStore } from "@/shared/stores/guest";
import { useGuestChatStore } from "@/shared/stores/guest-chat";
import type { MiniProgramChatImageFile } from "@/platform/media";

import { ChatBubble } from "./components/chat-bubble";
import { ChatComposer } from "./components/chat-composer";
import { buildChatRows, chatAnchorId } from "./utils";

/**
 * 顾客桌台聊天（小程序）：
 * - 状态机/乐观发送/未读水位/关闭态都在 consumer-core 的聊天控制器，本页只做展示与交互；
 * - 会话取当前游客凭据对应的桌（currentSessionId），不接受外部传入其它 sessionId；
 * - 实时：useSessionQueries 的共享桌会话 socket 把 chat 事件与重连事件回调给控制器；
 * - 滚动：新消息用 scrollIntoView 锚到最后一条；向上加载更早时锚住原第一条，保持视口不跳。
 */
export default function ChatPage() {
  const sessionId = useGuestStore((state) => state.currentSessionId) ?? "";
  const { hydrated } = useGuestSession(sessionId);

  const handleRealtimeEvent = useCallback(
    (event: SessionRealtimeEvent) => {
      const controller = useGuestChatStore.getState().getController(sessionId);
      if (!controller) return;
      if (event.type === "chat-message") {
        if (event.payload.sessionId === sessionId) controller.onSocketMessage(event.payload);
      } else if (event.type === "chat-closed") {
        if (event.payload.sessionId === sessionId) controller.onSocketClosed(event.payload);
      } else if (event.type === "connected") {
        void controller.refreshState();
      }
    },
    [sessionId],
  );

  const { token, session } = useSessionQueries(sessionId, {
    onRealtimeEvent: handleRealtimeEvent,
  });
  const { controller, snapshot } = useGuestChatController(sessionId, token);

  const rows = useMemo(() => buildChatRows(snapshot.bubbles), [snapshot.bubbles]);
  const loadingInitial = snapshot.phase === "loading" && snapshot.bubbles.length === 0;
  const loadFailed = snapshot.phase === "error";
  const composerVisible =
    snapshot.enabled !== false &&
    !snapshot.closed &&
    (snapshot.phase === "ready" || snapshot.bubbles.length > 0);
  const showEmpty =
    snapshot.bubbles.length === 0 && snapshot.enabled !== false && !snapshot.closed;

  const [draft, setDraft] = useState("");
  const draftRef = useRef("");
  const draftBoundRef = useRef<string | null>(null);
  const [scrollIntoView, setScrollIntoView] = useState("");
  const scrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingAnchorRef = useRef(false);
  const prevLenRef = useRef(0);
  const atBottomRef = useRef(true);
  const closedToastRef = useRef(false);
  const viewportHRef = useRef(0);

  const chatState = snapshot.state;
  const storeName = session?.store.name || chatState?.storeName || "";
  const tableName = session?.tableName || chatState?.tableName || "";
  const partySize = session?.partySize ?? chatState?.partySize ?? 0;
  const infoLine = useMemo(
    () =>
      [storeName, tableName ? `${tableName} 桌` : "", partySize ? `${partySize} 人` : ""]
        .filter(Boolean)
        .join(" · "),
    [storeName, tableName, partySize],
  );

  useEffect(() => {
    const title = tableName ? `${tableName}桌 · 联系服务员` : "联系服务员";
    void Taro.setNavigationBarTitle({ title });
  }, [tableName]);

  const scrollToBottom = useCallback(() => {
    if (!atBottomRef.current) return;
    const bubbles = useGuestChatStore.getState().snapshots[sessionId]?.bubbles ?? [];
    const last = bubbles[bubbles.length - 1];
    if (!last) return;
    const anchor = chatAnchorId(last.id);
    if (scrollTimerRef.current) clearTimeout(scrollTimerRef.current);
    // 同一元素重复设置 scrollIntoView 不会触发滚动：先清空再设置
    setScrollIntoView("");
    scrollTimerRef.current = setTimeout(() => {
      scrollTimerRef.current = null;
      setScrollIntoView(anchor);
    }, 40);
  }, [sessionId]);

  const markSeen = useCallback(() => {
    useGuestChatStore.getState().getController(sessionId)?.markSeen();
  }, [sessionId]);

  // ---------- 进入页面（首次/返回）拉状态 ----------
  useDidShow(() => {
    if (!controller) return;
    void (async () => {
      const phase = controller.getSnapshot().phase;
      if (phase === "idle" || phase === "error") await controller.start();
      else if (phase === "ready") await controller.refreshState();
      markSeen();
      atBottomRef.current = true;
      // 首次进入/返回都回到底部
      const bubbles = controller.getSnapshot().bubbles;
      const last = bubbles[bubbles.length - 1];
      if (last) setScrollIntoView(chatAnchorId(last.id));
    })();
  });

  // ---------- 气泡变化：新消息滚到底；加载更早则锚住原第一条 ----------
  useEffect(() => {
    const bubbles = snapshot.bubbles;
    if (bubbles.length === prevLenRef.current) return;
    const grew = bubbles.length > prevLenRef.current;
    prevLenRef.current = bubbles.length;
    if (!grew || bubbles.length === 0) return;
    const first = bubbles[0];
    if (pendingAnchorRef.current) {
      pendingAnchorRef.current = false;
      if (first) setScrollIntoView(chatAnchorId(first.id));
      return;
    }
    atBottomRef.current = true;
    scrollToBottom();
    markSeen();
  }, [snapshot.bubbles, scrollToBottom, markSeen]);

  // ---------- 会话被关闭：只提示一次 ----------
  useEffect(() => {
    if (!snapshot.closed) {
      closedToastRef.current = false;
      return;
    }
    if (closedToastRef.current) return;
    closedToastRef.current = true;
    toast("本次用餐已结束，如有需要请重新扫码");
  }, [snapshot.closed]);

  // 进入/切换会话时恢复本机草稿（刷新/退出小程序不丢未发送内容）
  useEffect(() => {
    if (!controller || draftBoundRef.current === sessionId) return;
    draftBoundRef.current = sessionId;
    const saved = controller.readDraft();
    draftRef.current = saved;
    setDraft(saved);
  }, [controller, sessionId]);

  const updateDraft = useCallback(
    (value: string) => {
      draftRef.current = value;
      setDraft(value);
      useGuestChatStore.getState().getController(sessionId)?.saveDraft(value);
    },
    [sessionId],
  );

  /** 快捷输入只追加到草稿，不直接发送；用户可继续编辑 */
  const pickQuick = useCallback(
    (chip: string) => {
      const next = appendQuickChatDraft(draftRef.current, chip, GUEST_CHAT_CONTENT_MAX);
      if (next === draftRef.current) {
        if (!draftRef.current.includes(chip)) toast("已达到字数上限，请精简后再添加");
        return;
      }
      updateDraft(next);
    },
    [updateDraft],
  );

  useEffect(() => {
    return () => {
      if (scrollTimerRef.current) clearTimeout(scrollTimerRef.current);
    };
  }, []);

  // 测量消息区视口高度（用于判断是否在底部），输入区出现/消失后重新量
  useEffect(() => {
    if (!hydrated || !sessionId) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      const query = Taro.createSelectorQuery();
      query.select("#chat-scroll").boundingClientRect();
      query.exec((res) => {
        if (cancelled) return;
        const rect = res?.[0] as { height?: number } | null;
        if (rect?.height) viewportHRef.current = rect.height;
      });
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [hydrated, sessionId, composerVisible]);

  function handleScroll(event: { detail: { scrollTop: number; scrollHeight: number } }): void {
    // 接近底部（80px 内）视为在底部，才自动跟随新消息
    const { scrollTop, scrollHeight } = event.detail;
    const viewport = viewportHRef.current || Taro.getSystemInfoSync().windowHeight * 0.6;
    atBottomRef.current = scrollTop + viewport >= scrollHeight - 80;
  }

  async function handleLoadOlder(): Promise<void> {
    if (!controller || snapshot.loadingOlder) return;
    const before = controller.getSnapshot().bubbles.length;
    const firstBefore = controller.getSnapshot().bubbles[0];
    if (!firstBefore) return;
    const anchorBefore = chatAnchorId(firstBefore.id);
    pendingAnchorRef.current = true;
    await controller.loadOlder();
    const after = controller.getSnapshot().bubbles;
    if (after.length > before) {
      // 新内容插在顶部，锚住原来的第一条，视口保持在原阅读位置
      setScrollIntoView(anchorBefore);
    } else {
      pendingAnchorRef.current = false;
    }
  }

  function reportOutcome(outcome: GuestChatSendOutcome, what: string): void {
    switch (outcome) {
      case "SENT":
        return;
      case "QUEUED":
        toast("网络不可用，消息已保存，联网后自动发送");
        return;
      case "CLOSED":
        toast("本次用餐已结束，消息未发送");
        return;
      case "FAILED":
        toast(`${what}失败，点击气泡可重试`);
        return;
      case "INVALID":
        toast("消息内容不符合要求，请修改后再试");
        return;
      case "DISABLED":
        toast("本店暂未开启在线咨询，可到门店信息拨打门店电话");
        return;
      case "NO_TOKEN":
        toast("页面已过期，请重新扫码");
        return;
      default:
        return;
    }
  }

  async function handleSend(): Promise<void> {
    const text = draftRef.current.trim();
    if (!text || !controller || snapshot.closed || snapshot.enabled === false) return;
    // 同步清空草稿引用：React state 异步更新期间连点发送也不会重复提交同一条
    draftRef.current = "";
    setDraft("");
    controller.clearDraft();
    const outcome = await controller.sendText(text);
    reportOutcome(outcome, "发送");
  }

  async function handleSendImage(
    file: MiniProgramChatImageFile,
    localPreview: string,
  ): Promise<void> {
    if (!controller || snapshot.closed || snapshot.enabled === false) return;
    atBottomRef.current = true;
    scrollToBottom();
    const outcome = await controller.sendImage(file, { localPreview });
    reportOutcome(outcome, "图片发送");
  }

  async function handleRetry(clientMsgId: string): Promise<void> {
    if (!controller) return;
    const outcome = await controller.retry(clientMsgId);
    reportOutcome(outcome, "重发");
  }

  async function retryLoad(): Promise<void> {
    if (!controller) return;
    await controller.start();
    markSeen();
    atBottomRef.current = true;
    scrollToBottom();
  }

  // ---------- 守卫态 ----------
  if (!hydrated) {
    return (
      <PageRoot theme="CLASSIC">
        <LoadingView text="正在进入联系服务员…" />
      </PageRoot>
    );
  }

  if (!sessionId || !token) {
    return (
      <PageRoot theme="CLASSIC">
        <ErrorView
          title="用餐凭证已失效"
          message="请重新扫描桌上的二维码进入点单"
          actionLabel="重新扫码"
          onAction={() => void Taro.redirectTo({ url: "/modules/scan/index?expired=1" })}
          secondaryLabel="返回首页"
          onSecondary={() => void Taro.switchTab({ url: "/modules/home/index" })}
        />
      </PageRoot>
    );
  }

  return (
    <PageRoot
      theme={session?.store ?? "CLASSIC"}
      className="flex h-screen flex-col overflow-hidden"
    >
      {/* 顶部信息条：门店·桌号·人数 */}
      <View className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--c-border)] bg-[var(--c-bg)] px-4 py-2.5">
        <View className="min-w-0 flex-1">
          <Text className="c-serif block truncate text-[30rpx] leading-tight text-[var(--c-text)]">
            {storeName || "联系服务员"}
          </Text>
          <Text className="mt-0.5 block truncate text-[22rpx] leading-none text-[var(--c-muted)]">
            {[tableName ? `${tableName} 桌` : "", partySize ? `${partySize} 人` : ""]
              .filter(Boolean)
              .join(" · ") || infoLine}
          </Text>
        </View>
      </View>

      <ScrollView
        id="chat-scroll"
        scrollY
        scrollIntoView={scrollIntoView}
        onScroll={handleScroll}
        className="min-h-0 flex-1"
        style={{ height: "0", flex: "1 1 0" }}
      >
        <View className="flex flex-col gap-3 px-4 py-3">
          {/* 已结束 / 未开启在线沟通 */}
          {snapshot.closed ? (
            <View className="c-notice c-notice-warn">
              <Text className="text-[25rpx] leading-relaxed">
                本次用餐已结束，暂时不能再发消息；如需帮助请重新扫码。
              </Text>
            </View>
          ) : snapshot.enabled === false ? (
            <View className="c-notice c-notice-warn">
              <View className="min-w-0 flex-1">
                <Text className="block text-[25rpx] leading-relaxed">
                  本店暂未开启在线咨询，可到门店信息拨打门店电话，或直接找身边的服务员。
                </Text>
                {session?.storeId ? (
                  <View
                    className="c-press c-btn-outline mt-2 h-8 min-h-0 w-[180rpx] rounded-full px-3 py-0"
                    onClick={() =>
                      void Taro.navigateTo({
                        url: `/modules/store/index?storeId=${session.storeId}&inSession=1`,
                      })
                    }
                  >
                    <Text className="whitespace-nowrap text-[23rpx] font-semibold text-[var(--c-primary)]">
                      门店信息
                    </Text>
                  </View>
                ) : null}
              </View>
            </View>
          ) : null}

          {/* 弱网/离线：消息先存本机，恢复联网自动补发 */}
          {!snapshot.closed && snapshot.enabled !== false && !snapshot.online ? (
            <View className="c-notice c-notice-warn">
              <Text className="text-[25rpx] leading-relaxed">
                当前网络不可用
                {snapshot.queuedCount > 0 ? `，${snapshot.queuedCount} 条消息已保存` : ""}
                ，联网后会自动发送。
              </Text>
            </View>
          ) : !snapshot.closed && snapshot.enabled !== false && snapshot.queuedCount > 0 ? (
            <View className="c-notice">
              <Text className="text-[25rpx] leading-relaxed">
                有 {snapshot.queuedCount} 条消息等待发送，正在自动补发…
              </Text>
            </View>
          ) : null}

          {/* 首次加载骨架 */}
          {loadingInitial ? (
            <View className="flex flex-col gap-3 py-2">
              <View className="h-[128rpx] w-[68%] rounded-[36rpx] bg-[var(--c-surface-2)]" />
              <View className="ml-auto h-[80rpx] w-[52%] rounded-[36rpx] bg-[var(--c-surface-2)]" />
              <View className="h-[96rpx] w-[60%] rounded-[36rpx] bg-[var(--c-surface-2)]" />
            </View>
          ) : loadFailed ? (
            <View className="flex flex-col items-center px-6 py-16 text-center">
              <Text className="text-[26rpx] leading-relaxed text-[var(--c-muted)]">
                {snapshot.error || "消息加载失败，请检查网络后重试"}
              </Text>
              <View className="c-press c-btn-secondary mt-4 h-9 min-h-0 px-5" onClick={() => void retryLoad()}>
                <Text className="text-[26rpx]">重新加载</Text>
              </View>
            </View>
          ) : (
            <>
              {snapshot.hasMore ? (
                <View className="flex justify-center">
                  <View
                    className={`c-press c-hit px-3 py-1.5 ${snapshot.loadingOlder ? "opacity-50" : ""}`}
                    onClick={() => {
                      if (!snapshot.loadingOlder) void handleLoadOlder();
                    }}
                  >
                    <Text className="text-[23rpx] text-[var(--c-muted)]">
                      {snapshot.loadingOlder ? "加载中…" : "加载更早的消息"}
                    </Text>
                  </View>
                </View>
              ) : snapshot.bubbles.length > 0 ? (
                <Text className="block text-center text-[21rpx] text-[var(--c-muted)]">
                  没有更早的消息了
                </Text>
              ) : null}

              {/* 空状态：说明（快捷输入固定在输入框上方） */}
              {showEmpty ? (
                <View className="flex flex-col items-center px-4 py-12 text-center">
                  <View className="flex h-16 w-16 items-center justify-center rounded-[32rpx] bg-[var(--c-primary-weak)] text-[var(--c-primary)]">
                    <Text className="c-serif text-[44rpx] leading-none">聊</Text>
                  </View>
                  <Text className="c-serif mt-3 block text-[31rpx] text-[var(--c-text)]">
                    有需要直接说
                  </Text>
                  {infoLine ? (
                    <Text className="mt-1 block text-[23rpx] text-[var(--c-muted)]">{infoLine}</Text>
                  ) : null}
                  <Text className="mt-1.5 block text-[25rpx] leading-relaxed text-[var(--c-muted)]">
                    门店员工看到会回复；同桌伙伴能看到对话，别发无关信息。
                  </Text>
                </View>
              ) : null}

              {rows.map((row) =>
                row.type === "time" ? (
                  <View key={row.key} className="my-0.5 flex justify-center">
                    <Text className="rounded-full bg-[var(--c-surface-2)] px-2.5 py-0.5 text-[21rpx] leading-none text-[var(--c-muted)]">
                      {row.label}
                    </Text>
                  </View>
                ) : (
                  <ChatBubble
                    key={row.key}
                    bubble={row.bubble}
                    sessionId={sessionId}
                    storeName={storeName}
                    closed={snapshot.closed}
                    onRetry={(id) => void handleRetry(id)}
                  />
                ),
              )}
            </>
          )}
        </View>
      </ScrollView>

      {/* 输入区 */}
      {composerVisible ? (
        <View
          className="shrink-0 border-t border-[var(--c-border)] bg-[var(--c-bg)] px-4 pt-2.5"
          style={{ paddingBottom: "calc(20rpx + env(safe-area-inset-bottom))" }}
        >
          {/* 输入框上方快捷语：点击只填入草稿，不直接发送 */}
          <ScrollView scrollX className="mb-2 w-full whitespace-nowrap">
            <View className="inline-flex flex-row gap-2 pb-1">
              {CONSUMER_CHAT_QUICK_CHIPS.map((chip) => (
                <View
                  key={chip}
                  className="c-press shrink-0 rounded-full border border-[var(--c-border)] bg-[var(--c-surface)] px-3 py-1.5"
                  onClick={() => pickQuick(chip)}
                >
                  <Text className="whitespace-nowrap text-[25rpx] text-[var(--c-text)]">{chip}</Text>
                </View>
              ))}
            </View>
          </ScrollView>
          <ChatComposer
            value={draft}
            onChange={updateDraft}
            placeholder={
              !snapshot.online
                ? "网络恢复后会自动发送…"
                : snapshot.queuedCount > 0
                  ? "正在自动补发，可继续输入…"
                  : "输入消息，服务员看到会回复"
            }
            disabled={snapshot.enabled === false || snapshot.closed}
            maxLength={GUEST_CHAT_CONTENT_MAX}
            onSend={() => void handleSend()}
            onSendImage={(file, preview) => void handleSendImage(file, preview)}
          />
        </View>
      ) : null}
    </PageRoot>
  );
}