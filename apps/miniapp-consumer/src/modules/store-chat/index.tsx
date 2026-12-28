import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ScrollView, Text, View } from "@tarojs/components";
import Taro, { useDidShow, useRouter } from "@tarojs/taro";
import { useQuery } from "@tanstack/react-query";

import { appendQuickChatDraft, type GuestChatSendOutcome } from "@restaurant/consumer-core";
import { GUEST_CHAT_CONTENT_MAX, STORE_INQUIRY_QUICK_PHRASES } from "@restaurant/shared/constants";

import { consumerApi } from "@/shared/api";
import { toast } from "@/shared/lib/toast";
import { PageRoot } from "@/shared/ui/page-root";
import { ErrorView, LoadingView } from "@/shared/ui/states";
import { useGuestChatStore } from "@/shared/stores/guest-chat";
import type { MiniProgramChatImageFile } from "@/platform/media";

import { ChatBubble } from "@/modules/chat/components/chat-bubble";
import { ChatComposer } from "@/modules/chat/components/chat-composer";
import { buildChatRows, chatAnchorId } from "@/modules/chat/utils";
import { useStoreInquiryChat } from "./use-store-inquiry-chat";

/** 小程序门店咨询聊天：未扫码也能联系门店；复用桌聊同一套气泡/控制器/弱网补发 */
export default function StoreChatPage() {
  const { params } = useRouter();
  const storeId = params.storeId ?? "";
  const { threadId, controller, snapshot, initializing, initError, retryInit } =
    useStoreInquiryChat(storeId);

  const storeQuery = useQuery({
    queryKey: ["consumer-store", storeId],
    queryFn: () => consumerApi.getStore(storeId),
    enabled: Boolean(storeId),
    retry: false,
  });
  const store = storeQuery.data ?? null;

  const [draft, setDraft] = useState("");
  const draftRef = useRef("");
  const draftBoundRef = useRef<string | null>(null);
  const [scrollIntoView, setScrollIntoView] = useState("");
  const scrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevLenRef = useRef(0);
  const closedToastRef = useRef(false);

  const rows = useMemo(() => buildChatRows(snapshot.bubbles), [snapshot.bubbles]);
  const storeName = snapshot.state?.storeName || store?.name || "联系门店";
  const loadingInitial = initializing || (snapshot.phase === "loading" && snapshot.bubbles.length === 0);
  const loadFailed = !initializing && (Boolean(initError) || snapshot.phase === "error");
  const composerVisible =
    !initializing &&
    !initError &&
    snapshot.enabled !== false &&
    !snapshot.closed &&
    (snapshot.phase === "ready" || snapshot.bubbles.length > 0);
  const showEmpty =
    snapshot.bubbles.length === 0 && snapshot.enabled !== false && !snapshot.closed;

  useEffect(() => {
    if (storeName) void Taro.setNavigationBarTitle({ title: storeName || "联系门店" });
  }, [storeName]);

  const scrollToBottom = useCallback(() => {
    const bubbles = useGuestChatStore.getState().snapshots[threadId]?.bubbles ?? [];
    const last = bubbles[bubbles.length - 1];
    if (!last) return;
    if (scrollTimerRef.current) clearTimeout(scrollTimerRef.current);
    setScrollIntoView("");
    scrollTimerRef.current = setTimeout(() => {
      scrollTimerRef.current = null;
      setScrollIntoView(chatAnchorId(last.id));
    }, 40);
  }, [threadId]);

  const markSeen = useCallback(() => {
    useGuestChatStore.getState().getController(threadId)?.markSeen();
  }, [threadId]);

  useDidShow(() => {
    if (!controller) return;
    const phase = controller.getSnapshot().phase;
    if (phase === "ready") void controller.refreshState();
    markSeen();
    scrollToBottom();
  });

  useEffect(() => {
    const len = snapshot.bubbles.length;
    if (len === prevLenRef.current) return;
    prevLenRef.current = len;
    if (len === 0) return;
    scrollToBottom();
    markSeen();
  }, [snapshot.bubbles.length, scrollToBottom, markSeen]);

  useEffect(() => {
    if (!snapshot.closed) {
      closedToastRef.current = false;
      return;
    }
    if (closedToastRef.current) return;
    closedToastRef.current = true;
    toast("本次门店咨询已结束，如需帮助可重新发起咨询");
  }, [snapshot.closed]);

  useEffect(() => {
    if (!controller || !threadId || draftBoundRef.current === threadId) return;
    draftBoundRef.current = threadId;
    const saved = controller.readDraft();
    draftRef.current = saved;
    setDraft(saved);
  }, [controller, threadId]);

  const updateDraft = useCallback(
    (value: string) => {
      draftRef.current = value;
      setDraft(value);
      useGuestChatStore.getState().getController(threadId)?.saveDraft(value);
    },
    [threadId],
  );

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

  useEffect(
    () => () => {
      if (scrollTimerRef.current) clearTimeout(scrollTimerRef.current);
    },
    [],
  );

  function reportOutcome(outcome: GuestChatSendOutcome): void {
    switch (outcome) {
      case "QUEUED":
        toast("网络不可用，消息已保存，联网后自动发送");
        return;
      case "CLOSED":
        toast("本次门店咨询已结束，消息未发送");
        return;
      case "FAILED":
        toast("发送失败，点击气泡可重试");
        return;
      case "INVALID":
        toast("消息内容不符合要求，请修改后再试");
        return;
      case "DISABLED":
        toast("门店暂未开放在线咨询，请直接致电门店");
        return;
      case "NO_TOKEN":
        toast("咨询已过期，请重新联系门店");
        return;
      default:
        return;
    }
  }

  async function handleSend(): Promise<void> {
    const text = draftRef.current.trim();
    if (!text || !controller || snapshot.closed || snapshot.enabled === false) return;
    draftRef.current = "";
    setDraft("");
    controller.clearDraft();
    reportOutcome(await controller.sendText(text));
  }

  async function handleSendImage(file: MiniProgramChatImageFile, localPreview: string): Promise<void> {
    if (!controller || snapshot.closed || snapshot.enabled === false) return;
    scrollToBottom();
    reportOutcome(await controller.sendImage(file, { localPreview }));
  }

  async function handleRetry(clientMsgId: string): Promise<void> {
    if (!controller) return;
    reportOutcome(await controller.retry(clientMsgId));
  }

  async function retryLoad(): Promise<void> {
    if (controller && !initError) {
      await controller.start();
      markSeen();
      scrollToBottom();
      return;
    }
    await retryInit();
  }

  function callStore(): void {
    if (store?.phone) void Taro.makePhoneCall({ phoneNumber: store.phone });
    else toast("该门店暂未提供联系电话");
  }

  if (!storeId) {
    return (
      <PageRoot theme="CLASSIC">
        <ErrorView title="缺少门店参数" message="请返回选择要联系的门店" actionLabel="选择门店" onAction={() => void Taro.redirectTo({ url: "/modules/store-contact/index" })} />
      </PageRoot>
    );
  }

  return (
    <PageRoot theme="CLASSIC" className="flex h-screen flex-col overflow-hidden">
      <View className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--c-border)] bg-[var(--c-bg)] px-4 py-2.5">
        <View className="min-w-0 flex-1">
          <Text className="c-eyebrow block">Contact Store</Text>
          <Text className="c-serif mt-0.5 block truncate text-[31rpx] leading-tight">{storeName}</Text>
          <Text className="mt-0.5 block truncate text-[22rpx] leading-none text-[var(--c-muted)]">
            订座 · 包间 · 菜单咨询
          </Text>
        </View>
        {store?.phone ? (
          <View className="c-press c-hit flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[var(--c-border)]" onClick={callStore}>
            <Text className="text-[26rpx]">☎</Text>
          </View>
        ) : null}
      </View>

      {loadingInitial ? (
        <LoadingView text="正在联系门店…" />
      ) : loadFailed ? (
        <View className="flex flex-1 flex-col items-center justify-center px-6 text-center">
          <Text className="text-[26rpx] leading-relaxed text-[var(--c-muted)]">
            {initError || snapshot.error || "联系门店失败，请重试"}
          </Text>
          <View className="c-press c-btn-secondary mt-4 h-9 min-h-0 px-5" onClick={() => void retryLoad()}>
            <Text className="text-[26rpx]">重新加载</Text>
          </View>
          {store?.phone ? (
            <Text className="mt-3 text-[24rpx] text-[var(--c-primary)]" onClick={callStore}>
              或拨打 {store.phone}
            </Text>
          ) : null}
        </View>
      ) : (
        <>
          <ScrollView
            id="chat-scroll"
            scrollY
            scrollIntoView={scrollIntoView}
            className="min-h-0 flex-1"
            style={{ height: "0", flex: "1 1 0" }}
          >
            <View className="flex flex-col gap-3 px-4 py-3">
              <View className="rounded-[20rpx] border border-[var(--c-border)] bg-[var(--c-surface)] px-3 py-2">
                <Text className="block text-center text-[22rpx] leading-relaxed text-[var(--c-muted)]">
                  {store?.businessHours ? `营业时间 ${store.businessHours} · ` : ""}
                  订座、包间、菜单等问题都可以先留言，具体预订结果以门店回复为准。
                </Text>
              </View>

              {snapshot.closed ? (
                <View className="c-notice c-notice-warn">
                  <Text className="text-[25rpx] leading-relaxed">
                    本次门店咨询已结束，暂时不能再发消息；如需帮助可重新发起咨询。
                  </Text>
                </View>
              ) : snapshot.enabled === false ? (
                <View className="c-notice c-notice-warn">
                  <Text className="text-[25rpx] leading-relaxed">门店暂未开放在线咨询，可直接致电门店。</Text>
                </View>
              ) : null}

              {!snapshot.closed && snapshot.enabled !== false && !snapshot.online ? (
                <View className="c-notice c-notice-warn">
                  <Text className="text-[25rpx] leading-relaxed">
                    当前网络不可用{snapshot.queuedCount > 0 ? `，${snapshot.queuedCount} 条消息已保存` : ""}，联网后会自动发送。
                  </Text>
                </View>
              ) : !snapshot.closed && snapshot.enabled !== false && snapshot.queuedCount > 0 ? (
                <View className="c-notice">
                  <Text className="text-[25rpx] leading-relaxed">
                    有 {snapshot.queuedCount} 条消息等待发送，正在自动补发…
                  </Text>
                </View>
              ) : null}

              {snapshot.hasMore ? (
                <View className="flex justify-center">
                  <View
                    className={`c-press c-hit px-3 py-1.5 ${snapshot.loadingOlder ? "opacity-50" : ""}`}
                    onClick={() => {
                      if (!snapshot.loadingOlder) void controller?.loadOlder();
                    }}
                  >
                    <Text className="text-[23rpx] text-[var(--c-muted)]">
                      {snapshot.loadingOlder ? "加载中…" : "加载更早的消息"}
                    </Text>
                  </View>
                </View>
              ) : snapshot.bubbles.length > 0 ? (
                <Text className="block text-center text-[21rpx] text-[var(--c-muted)]">没有更早的消息了</Text>
              ) : null}

              {showEmpty ? (
                <View className="flex flex-col items-center px-4 py-12 text-center">
                  <View className="flex h-16 w-16 items-center justify-center rounded-[32rpx] bg-[var(--c-primary-weak)] text-[var(--c-primary)]">
                    <Text className="c-serif text-[44rpx] leading-none">问</Text>
                  </View>
                  <Text className="c-serif mt-3 block text-[31rpx] text-[var(--c-text)]">
                    有订座或其他问题，给门店留言
                  </Text>
                  <Text className="mt-1.5 block text-[25rpx] leading-relaxed text-[var(--c-muted)]">
                    订座建议告诉我们：日期、时间、人数、姓名和电话，门店看到会回复。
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
                    sessionId={threadId}
                    storeName={storeName}
                    closed={snapshot.closed}
                    onRetry={(id) => void handleRetry(id)}
                  />
                ),
              )}
            </View>
          </ScrollView>

          {composerVisible ? (
            <View
              className="shrink-0 border-t border-[var(--c-border)] bg-[var(--c-bg)] px-4 pt-2.5"
              style={{ paddingBottom: "calc(20rpx + env(safe-area-inset-bottom))" }}
            >
              <ScrollView scrollX className="mb-2 w-full whitespace-nowrap">
                <View className="inline-flex flex-row gap-2 pb-1">
                  {STORE_INQUIRY_QUICK_PHRASES.map((chip) => (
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
                      : "想问什么？例如今晚 6 位有包间吗？"
                }
                disabled={snapshot.enabled === false || snapshot.closed}
                maxLength={GUEST_CHAT_CONTENT_MAX}
                onSend={() => void handleSend()}
                onSendImage={(file, preview) => void handleSendImage(file, preview)}
              />
            </View>
          ) : null}
        </>
      )}
    </PageRoot>
  );
}