import { useEffect, useRef, useState } from "react";

import { ScrollView, Text, Textarea, View } from "@tarojs/components";
import Taro, { usePullDownRefresh, useRouter, stopPullDownRefresh } from "@tarojs/taro";
import { useQueryClient } from "@tanstack/react-query";

import {
  CONSUMER_HOLD_LATER_LABEL,
  CONSUMER_HOLD_NOW_LABEL,
  ConsumerApiError,
  canSubmitCart,
  cartItemSummary,
  consumerErrorMessage,
  consumerQueryKeys,
  formatMoney,
  formatPricePerUnit,
  formatWeightQuantity,
  heldOrdersOf,
  isPendingWeight,
  newOpId,
  orderTimingNotice,
  sessionOrderBlockReason,
} from "@restaurant/consumer-core";
import {
  CONSUMER_CART_MAX_QUANTITY,
  CONSUMER_CART_REMARK_MAX_LENGTH,
  CONSUMER_ORDER_REMARK_MAX_LENGTH,
  CONSUMER_WEIGHTED_ORDER_NOTE,
  CONSUMER_WEIGHTED_PENDING_LABEL,
} from "@restaurant/shared/constants";
import type {
  ConsumerCart,
} from "@restaurant/shared";

import { GlyphIcon } from "@/shared/ui/glyph-icon";
import { consumerApi, track } from "@/shared/api";
import { toast } from "@/shared/lib/toast";
import { Input, QuantityStepper, Sheet } from "@restaurant/ui-react";

import { PageRoot } from "@/shared/ui/page-root";

import { ErrorView, LoadingView } from "@/shared/ui/states";

import { useInvalidateOnShow, useSessionQueries } from "@/modules/session/use-session-queries";
import { ServiceButton } from "@/modules/session/components/service-button";

export default function CartPage() {
  const { params } = useRouter();
  const sessionId = params.sessionId ?? "";
  const queryClient = useQueryClient();
  const { token, hydrated, sessionQuery, cartQuery, session, orderable } =
    useSessionQueries(sessionId);
  const [orderRemark, setOrderRemark] = useState("");
  /** 上菜安排：未手动选择时跟随本桌是否已有稍后上菜单（有则默认继续，避免加菜被静默带入等叫） */
  const [holdChoice, setHoldChoice] = useState<"now" | "later" | null>(null);
  const holdTouchedRef = useRef(false);
  const heldOrders = heldOrdersOf(session?.orders ?? []);
  const heldCount = heldOrders.length;
  const effectiveHoldChoice = holdChoice ?? (heldCount > 0 ? "later" : "now");
  function selectHold(next: "now" | "later"): void {
    holdTouchedRef.current = true;
    setHoldChoice(next);
  }
  const [busyItemIds, setBusyItemIds] = useState<Set<string>>(new Set());
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingRemark, setEditingRemark] = useState("");
  const [remarkFocused, setRemarkFocused] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false);
  const [submitConfirmOpen, setSubmitConfirmOpen] = useState(false);
  const pendingOrderOpIdRef = useRef<string | null>(null);
  // 同步在途锁：React state 更新前的连续点击也要挡住
  const busyItemIdsRef = useRef<Set<string>>(new Set());
  const submittingRef = useRef(false);
  const clearingRef = useRef(false);

  useInvalidateOnShow(sessionId, true);

  usePullDownRefresh(() => {
    if (!sessionId) {
      void stopPullDownRefresh();
      return;
    }
    void Promise.all([cartQuery.refetch(), sessionQuery.refetch()]).finally(() => {
      void stopPullDownRefresh();
    });
  });

  const cart = cartQuery.data ?? null;
  const items = [...(cart?.items ?? [])].sort((a, b) => a.id.localeCompare(b.id));
  const unavailableItems = items.filter((item) => !item.available);
  const hasPendingWeighted = items.some(isPendingWeight);
  const canOrder = orderable;
  const blockReason = session ? sessionOrderBlockReason(session, "detail") : "";
  const payNotice = orderTimingNotice(session?.settings.orderTiming);
  const itemsLength = items.length;

  // 确认单打开期间若同桌清空/提交了购物车：自动关闭并提示，避免停留在空清单上
  useEffect(() => {
    if (submitConfirmOpen && itemsLength === 0 && !submittingRef.current) {
      setSubmitConfirmOpen(false);
      toast("同桌刚清空了购物车，请重新选择菜品");
    }
  }, [submitConfirmOpen, itemsLength]);

  function setCart(next: ConsumerCart): void {
    queryClient.setQueryData(consumerQueryKeys.cart(sessionId), next);
    pendingOrderOpIdRef.current = null;
  }

  async function mutateItem(itemId: string, action: () => Promise<ConsumerCart>): Promise<void> {
    if (busyItemIdsRef.current.has(itemId)) return;
    busyItemIdsRef.current.add(itemId);
    setBusyItemIds((current) => new Set(current).add(itemId));
    try {
      setCart(await action());
    } catch (error) {
      toast(error instanceof Error ? error.message : "操作失败，请重试");
      void cartQuery.refetch();
      void sessionQuery.refetch();
    } finally {
      busyItemIdsRef.current.delete(itemId);
      setBusyItemIds((current) => {
        const next = new Set(current);
        next.delete(itemId);
        return next;
      });
    }
  }

  function updateQuantity(itemId: string, quantity: number): void {
    void mutateItem(itemId, () =>
      consumerApi.updateCartItem(token, itemId, { opId: newOpId(), quantity }),
    );
  }

  function removeItem(itemId: string): void {
    void mutateItem(itemId, () => consumerApi.removeCartItem(token, itemId, newOpId()));
  }

  function startEditRemark(itemId: string, current: string | null): void {
    setEditingId(itemId);
    setEditingRemark(current ?? "");
  }

  function saveRemark(itemId: string): void {
    const remark = editingRemark.trim();
    setEditingId(null);
    void mutateItem(itemId, () =>
      consumerApi.updateCartItem(token, itemId, {
        opId: newOpId(),
        remark: remark || null,
      }),
    );
  }

  async function clearCart(): Promise<void> {
    if (clearingRef.current || items.length === 0) return;
    clearingRef.current = true;
    setClearConfirmOpen(false);
    setClearing(true);
    try {
      setCart(await consumerApi.clearCart(token, newOpId()));
      toast("已清空购物车");
    } catch (error) {
      toast(error instanceof Error ? error.message : "清空失败");
      void cartQuery.refetch();
    } finally {
      clearingRef.current = false;
      setClearing(false);
    }
  }

  function openSubmitConfirm(): void {
    const current = cart;
    if (submittingRef.current || !current || !canSubmitCart(current)) return;
    if (!canOrder) {
      toast(blockReason || "当前暂不可下单");
      return;
    }
    setSubmitConfirmOpen(true);
  }

  async function submit(): Promise<void> {
    if (submittingRef.current) return;
    const current = cart;
    if (!current || !canSubmitCart(current)) {
      setSubmitConfirmOpen(false);
      toast("同桌刚更新了购物车，请确认最新菜品后再提交");
      void cartQuery.refetch();
      return;
    }
    if (!canOrder) {
      setSubmitConfirmOpen(false);
      toast(blockReason || "当前暂不可下单");
      return;
    }
    submittingRef.current = true;
    setSubmitting(true);
    if (!pendingOrderOpIdRef.current) pendingOrderOpIdRef.current = newOpId();
    try {
      const remark = orderRemark.trim();
      const holdSelected = effectiveHoldChoice === "later";
      const result = await consumerApi.submitOrder(token, {
        opId: pendingOrderOpIdRef.current,
        ...(remark ? { remark } : {}),
        // 显式传 true/false：false 让本轮在本桌等叫时也立即制作，不再被静默继承
        hold: holdSelected,
      });
      pendingOrderOpIdRef.current = null;
      holdTouchedRef.current = false;
      setHoldChoice(null);
      setSubmitConfirmOpen(false);
      queryClient.setQueryData(consumerQueryKeys.session(sessionId), result.session);
      void queryClient.invalidateQueries({ queryKey: consumerQueryKeys.cart(sessionId) });
      void queryClient.invalidateQueries({ queryKey: consumerQueryKeys.session(sessionId) });
      void queryClient.invalidateQueries({ queryKey: consumerQueryKeys.menu(sessionId) });
      const payLater = result.session.settings.orderTiming === "ON_PAY";
      track(
        "order_submitted",
        {
          itemCount: current.itemCount,
          totalAmount: current.totalAmount,
          orderTiming: result.session.settings.orderTiming,
        },
        token,
      );
      toast(
        payLater
          ? "订单已提交，请到前台付款，付款后开始制作"
          : holdSelected
            ? "下单成功，已选稍后上菜，想上时在订单页通知服务员"
            : "下单成功，后厨已收到",
        "success",
      );
      void Taro.redirectTo({
        url: `/modules/orders/index?sessionId=${sessionId}&submitted=1`,
      });
    } catch (error) {
      setSubmitConfirmOpen(false);
      const message = consumerErrorMessage(
        undefined,
        error instanceof Error ? error.message : undefined,
      );
      track(
        "order_submit_failed",
        { code: error instanceof ConsumerApiError ? error.code : 0 },
        token,
      );
      toast(message);
      if (
        message.includes("已结账") ||
        message.includes("暂停接单") ||
        message.includes("已结束")
      ) {
        void sessionQuery.refetch();
      }
      // 失败原因可能是菜品售罄/改价/下架：购物车与菜单都要立即对齐服务端最新状态
      void queryClient.invalidateQueries({ queryKey: consumerQueryKeys.cart(sessionId) });
      void queryClient.invalidateQueries({ queryKey: consumerQueryKeys.menu(sessionId) });
      void queryClient.invalidateQueries({ queryKey: consumerQueryKeys.session(sessionId) });
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  function goMenu(): void {
    const pages = Taro.getCurrentPages();
    if (pages.length > 1) {
      void Taro.navigateBack();
    } else {
      void Taro.redirectTo({ url: `/modules/menu/index?sessionId=${sessionId}` });
    }
  }

  if (!sessionId) {
    return (
      <PageRoot theme="CLASSIC">
        <ErrorView
          title="缺少桌台会话"
          message="请从首页扫码进入点单"
          actionLabel="返回首页"
          onAction={() => void Taro.switchTab({ url: "/modules/home/index" })}
        />
      </PageRoot>
    );
  }

  if (!hydrated) {
    return (
      <PageRoot theme="CLASSIC">
        <LoadingView />
      </PageRoot>
    );
  }

  if (!token) {
    return (
      <PageRoot theme="CLASSIC">
        <ErrorView
          title="用餐凭证已失效"
          message="请重新扫描桌上的二维码进入点单"
          actionLabel="重新扫码"
          onAction={() => void Taro.redirectTo({ url: "/modules/scan/index?expired=1" })}
        />
      </PageRoot>
    );
  }

  if ((sessionQuery.isPending && !session) || (sessionQuery.isError && !session)) {
    return (
      <PageRoot theme="CLASSIC">
        {sessionQuery.isPending && !session ? (
          <LoadingView text="正在加载购物车…" />
        ) : (
          <ErrorView
            title="桌台信息加载失败"
            message="请检查网络后重试"
            actionLabel="重新加载"
            onAction={() => void sessionQuery.refetch()}
          />
        )}
      </PageRoot>
    );
  }

  const serviceVisible =
    !!session && (session.status === "OPEN" || session.status === "SETTLED") && !!token;
  const canSubmit = cart ? canSubmitCart(cart) : false;
  const showSubmitDisabled = submitting || !canSubmit || !canOrder;

  return (
    <PageRoot theme={session?.store ?? "CLASSIC"} className="pb-40">
      {!canOrder && session ? (
        <View className="c-notice c-notice-warn mx-4 mt-3">
          <Text className="text-[25rpx] leading-relaxed">{blockReason}</Text>
        </View>
      ) : null}

      <View className="px-4 pt-3">
        {payNotice ? (
          <View className="c-notice c-notice-warn mb-3">
            <Text className="text-[25rpx] leading-relaxed">{payNotice}</Text>
          </View>
        ) : null}
        <View className="flex items-center gap-2.5 border-y border-[var(--c-border)] py-2.5">
          <View className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--c-accent)]" />
          <Text className="min-w-0 flex-1 text-[23rpx] leading-relaxed tracking-[0.02em] text-[var(--c-muted)]">
            同桌共享购物车，伙伴加入或修改会实时同步
          </Text>
          {/* 服务入口放在顶部信息区右侧：不占底部提交栏、不加悬浮球 */}
          {serviceVisible ? (
            <ServiceButton
              sessionId={sessionId}
              token={token}
              storeId={session.storeId}
            />
          ) : null}
        </View>

        {unavailableItems.length > 0 ? (
          <View className="c-notice c-notice-danger mt-3 flex-col">
            <Text className="block text-[25rpx] font-semibold leading-relaxed">
              以下菜品已售罄或暂不可点，请移除后提交
            </Text>
            <View className="mt-1.5 flex flex-col gap-1">
              {unavailableItems.map((item) => (
                <Text key={item.id} className="text-[23rpx] leading-relaxed">
                  · {item.goodsName}（{item.unavailableReason || "已售罄"}）
                </Text>
              ))}
            </View>
          </View>
        ) : null}

        {cartQuery.isPending && !cart ? (
          <LoadingView text="正在加载购物车…" className="py-10" />
        ) : cartQuery.isError && !cart ? (
          <ErrorView
            title="购物车加载失败"
            message="请检查网络后重试"
            actionLabel="重新加载"
            onAction={() => void cartQuery.refetch()}
          />
        ) : items.length === 0 ? (
          <View className="mt-8 flex flex-col items-center px-6 pb-10 text-center">
            <View className="c-dish-placeholder h-[160rpx] w-[160rpx] rounded-full">
              <GlyphIcon name="bag" className="relative z-10 text-[52rpx] text-[var(--c-primary)]" />
            </View>
            <Text className="c-serif mt-5 block text-[36rpx]">食单尚空</Text>
            <Text className="mt-2 block text-[24rpx] leading-relaxed tracking-[0.03em] text-[var(--c-muted)]">
              从菜单里挑几道喜欢的菜，同桌一起选
            </Text>
            <View className="c-press c-btn-primary mt-6 w-[320rpx]" onClick={goMenu}>
              <Text>去点菜</Text>
            </View>
          </View>
        ) : (
          <>
            <View className="mt-3 flex flex-col gap-3">
              {items.map((item) => {
                const busy = busyItemIds.has(item.id);
                return (
                  <View
                    key={item.id}
                    className={`c-card p-4 ${
                      item.available ? "" : "border-[#e6bcb2]"
                    }`}
                  >
                    <View className="flex items-start justify-between gap-2">
                      <View className="min-w-0 flex-1">
                        <View className="flex flex-wrap items-center gap-2">
                          <Text className="c-serif truncate text-[32rpx] leading-snug">
                            {item.goodsName}
                          </Text>
                          {item.addedBySelf === false ? (
                            <View className="shrink-0 rounded-[10rpx] border border-[rgba(165,123,69,0.45)] px-2 py-0.5">
                              <Text className="text-[20rpx] tracking-[0.04em] text-[var(--c-accent)]">同桌加的</Text>
                            </View>
                          ) : item.addedBySelf === true ? (
                            <View className="shrink-0 rounded-[10rpx] border border-[var(--c-border)] px-2 py-0.5">
                              <Text className="text-[20rpx] tracking-[0.04em] text-[var(--c-muted)]">我加的</Text>
                            </View>
                          ) : null}
                          {!item.available ? (
                            <View className="shrink-0 rounded-[10rpx] border border-[#e6bcb2] bg-[#f9e8e3] px-2 py-0.5">
                              <Text className="text-[20rpx] text-[#7c2b20]">
                                {item.unavailableReason || "不可点"}
                              </Text>
                            </View>
                          ) : null}
                        </View>
                        {cartItemSummary(item) ? (
                          <Text className="mt-1.5 block truncate text-[23rpx] leading-relaxed text-[var(--c-muted)]">
                            {cartItemSummary(item)}
                          </Text>
                        ) : null}
                        {item.remark && editingId !== item.id ? (
                          <Text className="mt-1 block text-[23rpx] leading-relaxed text-[var(--c-muted)]">
                            备注：{item.remark}
                          </Text>
                        ) : null}
                      </View>
                      <View
                        className={`c-press c-hit shrink-0 px-2 py-1 text-[23rpx] text-[var(--c-muted)] ${
                          busy ? "opacity-40" : ""
                        }`}
                        onClick={() => {
                          if (!busy) removeItem(item.id);
                        }}
                      >
                        <Text>删除</Text>
                      </View>
                    </View>

                    {editingId === item.id ? (
                      <View className="mt-3">
                        <Input
                          value={editingRemark}
                          maxlength={CONSUMER_CART_REMARK_MAX_LENGTH}
                          confirmType="done"
                          onInput={(event) =>
                            setEditingRemark(
                              event.detail.value.slice(0, CONSUMER_CART_REMARK_MAX_LENGTH),
                            )
                          }
                          onConfirm={() => saveRemark(item.id)}
                          placeholder="口味备注（选填）"
                          placeholderClass="c-input-placeholder"
                          className="c-field h-auto w-full px-3.5 py-2.5 text-[30rpx]"
                        />
                        <View className="mt-2 flex items-center justify-between gap-2">
                          <Text className="text-[22rpx] text-[var(--c-muted)]">
                            {editingRemark.length}/{CONSUMER_CART_REMARK_MAX_LENGTH}
                          </Text>
                          <View className="flex shrink-0 gap-2">
                            <View
                              className="c-press rounded-[16rpx] border border-[var(--c-border)] px-4 py-1.5"
                              onClick={() => setEditingId(null)}
                            >
                              <Text className="text-[24rpx] text-[var(--c-text)]">取消</Text>
                            </View>
                            <View
                              className="c-press rounded-[16rpx] bg-[var(--c-primary)] px-4 py-1.5"
                              onClick={() => saveRemark(item.id)}
                            >
                              <Text className="text-[24rpx] font-medium text-[var(--c-on-primary)]">保存</Text>
                            </View>
                          </View>
                        </View>
                      </View>
                    ) : null}

                    <View className="mt-3 flex flex-wrap items-center justify-between gap-x-2 gap-y-2 border-t border-[var(--c-border)] pt-3">
                      <View>
                        <Text
                          className={`c-serif block text-[32rpx] font-semibold ${
                            isPendingWeight(item) ? "text-[var(--c-accent)]" : "text-[var(--c-primary)]"
                          }`}
                        >
                          {isPendingWeight(item)
                            ? CONSUMER_WEIGHTED_PENDING_LABEL
                            : formatMoney(item.lineAmount)}
                        </Text>
                        <Text className="mt-1 block text-[22rpx] text-[var(--c-muted)]">
                          单价 {formatPricePerUnit(item.unitPrice, item.unit)}
                        </Text>
                        {item.pricingType === "WEIGHTED" ? (
                          <Text className="mt-1 block text-[22rpx] text-[var(--c-muted)]">
                            {isPendingWeight(item)
                              ? "下单后由服务员称重并录入金额"
                              : `称重 ${formatWeightQuantity(item, item.unit)}`}
                          </Text>
                        ) : null}
                      </View>
                      <View className="ml-auto flex shrink-0 items-center gap-2">
                        {editingId !== item.id ? (
                          <View
                            className="c-press c-hit rounded-[16rpx] border border-[var(--c-border)] px-3 py-1.5"
                            onClick={() => startEditRemark(item.id, item.remark)}
                          >
                            <Text className="text-[24rpx] text-[var(--c-muted)]">
                              {item.remark ? "改备注" : "加备注"}
                            </Text>
                          </View>
                        ) : null}
                        {item.pricingType === "WEIGHTED" ? (
                          <View className="rounded-full border border-[var(--c-border)] px-3 py-1.5">
                            <Text className="text-[22rpx] text-[var(--c-muted)]">1 份 · 称重</Text>
                          </View>
                        ) : (
                          <QuantityStepper
                            value={item.quantity}
                            min={1}
                            max={CONSUMER_CART_MAX_QUANTITY}
                            disabled={busy || !item.available}
                            onChange={(next) => updateQuantity(item.id, next)}
                          />
                        )}
                      </View>
                    </View>
                  </View>
                );
              })}
            </View>

            {/* 整单备注 */}
            <View className="mt-5 border-t border-[var(--c-border)] pt-4">
              <View className="flex items-center justify-between">
                <Text className="text-[25rpx] font-semibold tracking-[0.06em]">整单备注</Text>
                <Text className="text-[22rpx] text-[var(--c-muted)]">
                  {orderRemark.length}/{CONSUMER_ORDER_REMARK_MAX_LENGTH}
                </Text>
              </View>
              <Textarea
                value={orderRemark}
                maxlength={CONSUMER_ORDER_REMARK_MAX_LENGTH}
                onInput={(event) =>
                  setOrderRemark(event.detail.value.slice(0, CONSUMER_ORDER_REMARK_MAX_LENGTH))
                }
                onFocus={() => setRemarkFocused(true)}
                onBlur={() => setRemarkFocused(false)}
                placeholder="如：一起上菜、忌口等（选填）"
                placeholderClass="c-textarea-placeholder"
                className={`c-field mt-2.5 w-full px-3.5 py-3 text-[28rpx] ${
                  remarkFocused ? "border-[var(--c-primary)]" : ""
                }`}
                style={{ width: "100%", minHeight: "140rpx" }}
              />
            </View>

            {/* 上菜安排：用顾客语言表达，不暴露后厨「等叫 / 叫起」术语 */}
            <View className="c-card mt-4 p-4">
              <View className="flex items-center justify-between gap-3">
                <View className="min-w-0 flex-1">
                  <Text className="block text-[25rpx] font-semibold tracking-[0.06em]">上菜安排</Text>
                  <Text className="mt-1 block text-[22rpx] leading-relaxed text-[var(--c-muted)]">
                    {effectiveHoldChoice === "later"
                      ? "后厨收到订单后先不制作，想上时再通知服务员"
                      : "提交后后厨立即开始制作"}
                  </Text>
                </View>
                <Text
                  className={`shrink-0 text-[22rpx] tracking-[0.04em] ${
                    effectiveHoldChoice === "later"
                      ? "text-[var(--c-accent)]"
                      : "text-[var(--c-muted)]"
                  }`}
                >
                  {effectiveHoldChoice === "later" ? "想上时再通知" : "默认"}
                </Text>
              </View>

              <View className="mt-3 grid grid-cols-2 gap-2.5">
                <View
                  className={`c-press rounded-[20rpx] border px-3 py-3 ${
                    effectiveHoldChoice === "now"
                      ? "border-[var(--c-primary)] bg-[var(--c-primary-weak)]"
                      : "border-[var(--c-border)] bg-[var(--c-surface)]"
                  }`}
                  onClick={() => selectHold("now")}
                >
                  <View className="flex items-center justify-between gap-2">
                    <Text className="text-[25rpx] font-semibold">{CONSUMER_HOLD_NOW_LABEL}</Text>
                    <View
                      className={`flex h-[30rpx] w-[30rpx] shrink-0 items-center justify-center rounded-full border ${
                        effectiveHoldChoice === "now"
                          ? "border-[var(--c-primary)]"
                          : "border-[var(--c-border)]"
                      }`}
                    >
                      {effectiveHoldChoice === "now" ? (
                        <View className="h-[14rpx] w-[14rpx] rounded-full bg-[var(--c-primary)]" />
                      ) : null}
                    </View>
                  </View>
                  <Text className="mt-1.5 block text-[22rpx] leading-relaxed text-[var(--c-muted)]">
                    后厨马上开始制作
                  </Text>
                </View>
                <View
                  className={`c-press rounded-[20rpx] border px-3 py-3 ${
                    effectiveHoldChoice === "later"
                      ? "border-[var(--c-primary)] bg-[var(--c-primary-weak)]"
                      : "border-[var(--c-border)] bg-[var(--c-surface)]"
                  }`}
                  onClick={() => selectHold("later")}
                >
                  <View className="flex items-center justify-between gap-2">
                    <Text className="text-[25rpx] font-semibold">{CONSUMER_HOLD_LATER_LABEL}</Text>
                    <View
                      className={`flex h-[30rpx] w-[30rpx] shrink-0 items-center justify-center rounded-full border ${
                        effectiveHoldChoice === "later"
                          ? "border-[var(--c-primary)]"
                          : "border-[var(--c-border)]"
                      }`}
                    >
                      {effectiveHoldChoice === "later" ? (
                        <View className="h-[14rpx] w-[14rpx] rounded-full bg-[var(--c-primary)]" />
                      ) : null}
                    </View>
                  </View>
                  <Text className="mt-1.5 block text-[22rpx] leading-relaxed text-[var(--c-muted)]">
                    先不制作，想上时通知服务员
                  </Text>
                </View>
              </View>

              {heldCount > 0 ? (
                <View className="mt-2.5 flex items-start gap-1.5">
                  <View className="mt-[12rpx] h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--c-accent)]" />
                  <Text className="min-w-0 flex-1 text-[22rpx] leading-relaxed text-[var(--c-muted)]">
                    本桌已有 {heldCount} 轮{CONSUMER_HOLD_LATER_LABEL}，本轮默认继续；想让这几道先上，可选「{CONSUMER_HOLD_NOW_LABEL}」。
                  </Text>
                </View>
              ) : null}
            </View>

            <View
              className="c-press mt-5 flex justify-center py-2 text-[24rpx] text-[var(--c-muted)]"
              onClick={() => setClearConfirmOpen(true)}
            >
              <Text className="underline decoration-dotted underline-offset-4">清空购物车</Text>
            </View>
          </>
        )}
      </View>

      {/* 底部提交栏 */}
      {cart && items.length > 0 ? (
        <View className="c-bottom-bar c-safe-bottom fixed inset-x-0 bottom-0 z-30 px-4 pt-3">
          <View className="mb-2.5 flex items-end justify-between px-1">
            <Text className="text-[23rpx] tracking-[0.03em] text-[var(--c-muted)]">
              共 {cart.itemCount} 件{unavailableItems.length > 0 ? " · 含不可点菜品" : ""}
              {hasPendingWeighted ? " · 含称重菜" : ""}
            </Text>
            <View className="flex items-baseline gap-1">
              <Text className="text-[22rpx] text-[var(--c-muted)]">
                {hasPendingWeighted ? "已选合计（不含称重菜）" : "合计"}
              </Text>
              <Text className="c-serif text-[40rpx] font-semibold text-[var(--c-primary)]">
                {formatMoney(cart.totalAmount)}
              </Text>
            </View>
          </View>
          {hasPendingWeighted ? (
            <Text className="mb-2 block px-1 text-[22rpx] leading-relaxed text-[var(--c-accent)]">
              {CONSUMER_WEIGHTED_ORDER_NOTE}
            </Text>
          ) : null}
          <View
            className={`c-press c-btn-primary ${showSubmitDisabled ? "opacity-45" : ""}`}
            onClick={() => {
              if (!showSubmitDisabled) openSubmitConfirm();
            }}
          >
            <Text>
              {submitting
                ? "正在提交…"
                : !canOrder
                  ? blockReason || "当前暂不可下单"
                  : cart.hasUnavailable
                    ? "请先移除不可点菜品"
                    : "提交订单"}
            </Text>
          </View>
        </View>
      ) : null}

      {/* 提交确认 */}
      <Sheet
        open={submitConfirmOpen}
        title="确认提交本桌订单"
        onClose={() => setSubmitConfirmOpen(false)}
      >
        <View className="px-5 pb-6 pt-3">
          {payNotice ? (
            <View className="c-notice c-notice-warn mb-3">
              <Text className="text-[24rpx] leading-relaxed">{payNotice}</Text>
            </View>
          ) : null}
          <Text className="block text-[25rpx] leading-relaxed text-[var(--c-muted)]">
            将提交全桌共享购物车中的全部菜品，同桌伙伴会同步看到这笔订单。
          </Text>
          {unavailableItems.length > 0 ? (
            <View className="c-notice c-notice-danger mt-3">
              <Text className="text-[24rpx] leading-relaxed">
                有菜品刚变为不可点（{unavailableItems.map((item) => item.goodsName).join("、")}
                ），请先返回购物车移除后再提交。
              </Text>
            </View>
          ) : null}
          {hasPendingWeighted ? (
            <View className="c-notice c-notice-warn mt-3">
              <Text className="text-[24rpx] leading-relaxed">{CONSUMER_WEIGHTED_ORDER_NOTE}</Text>
            </View>
          ) : null}
          <View className="mt-4 border-y border-[var(--c-border)] py-2">
            <ScrollView scrollY className="max-h-[440rpx]">
              <View className="flex flex-col gap-3 py-1">
                {items.map((item) => (
                  <View key={item.id} className="flex items-start justify-between gap-3">
                    <View className="min-w-0 flex-1">
                      <Text className="c-serif block truncate text-[28rpx]">
                        {item.goodsName} × {item.quantity}
                      </Text>
                      {item.pricingType === "WEIGHTED" ? (
                        <Text className="mt-1 block truncate text-[23rpx] text-[var(--c-muted)]">
                          单价 {formatPricePerUnit(item.unitPrice, item.unit)} · 金额由服务员称重后录入
                        </Text>
                      ) : null}
                      {cartItemSummary(item) ? (
                        <Text className="mt-1 block truncate text-[23rpx] text-[var(--c-muted)]">
                          {cartItemSummary(item)}
                        </Text>
                      ) : null}
                      {item.remark ? (
                        <Text className="mt-1 block truncate text-[23rpx] text-[var(--c-muted)]">
                          备注：{item.remark}
                        </Text>
                      ) : null}
                    </View>
                    <Text
                      className={`shrink-0 text-[26rpx] font-medium ${
                        isPendingWeight(item) ? "text-[var(--c-accent)]" : "text-[var(--c-primary)]"
                      }`}
                    >
                      {isPendingWeight(item)
                        ? CONSUMER_WEIGHTED_PENDING_LABEL
                        : formatMoney(item.lineAmount)}
                    </Text>
                  </View>
                ))}
              </View>
            </ScrollView>
          </View>
          <View className="mt-3.5 flex items-end justify-between px-1">
            <Text className="text-[24rpx] text-[var(--c-muted)]">共 {cart?.itemCount ?? 0} 件</Text>
            <View className="flex items-baseline gap-1">
              <Text className="text-[22rpx] text-[var(--c-muted)]">
                {hasPendingWeighted ? "已选合计（不含称重菜）" : "合计"}
              </Text>
              <Text className="c-serif text-[38rpx] font-semibold text-[var(--c-primary)]">
                {formatMoney(cart?.totalAmount ?? 0)}
              </Text>
            </View>
          </View>
          {orderRemark.trim() ? (
            <Text className="mt-2 block px-1 text-[23rpx] leading-relaxed text-[var(--c-muted)]">
              整单备注：{orderRemark.trim()}
            </Text>
          ) : null}
          <View className="mt-3.5 rounded-[20rpx] border border-[var(--c-border)] bg-[var(--c-surface)] px-3.5 py-3">
            <View className="flex items-center justify-between gap-3">
              <Text className="shrink-0 text-[24rpx] font-medium text-[var(--c-text)]">上菜安排</Text>
              <View className="flex shrink-0 rounded-[16rpx] border border-[var(--c-border)] bg-[var(--c-surface-2)] p-[4rpx]">
                <View
                  className={`c-press rounded-[12rpx] px-2.5 py-1 ${
                    effectiveHoldChoice === "now"
                      ? "bg-[var(--c-primary)]"
                      : ""
                  }`}
                  onClick={() => selectHold("now")}
                >
                  <Text
                    className={`text-[22rpx] font-medium ${
                      effectiveHoldChoice === "now"
                        ? "text-[var(--c-on-primary)]"
                        : "text-[var(--c-muted)]"
                    }`}
                  >
                    {CONSUMER_HOLD_NOW_LABEL}
                  </Text>
                </View>
                <View
                  className={`c-press rounded-[12rpx] px-2.5 py-1 ${
                    effectiveHoldChoice === "later"
                      ? "bg-[var(--c-primary)]"
                      : ""
                  }`}
                  onClick={() => selectHold("later")}
                >
                  <Text
                    className={`text-[22rpx] font-medium ${
                      effectiveHoldChoice === "later"
                        ? "text-[var(--c-on-primary)]"
                        : "text-[var(--c-muted)]"
                    }`}
                  >
                    {CONSUMER_HOLD_LATER_LABEL}
                  </Text>
                </View>
              </View>
            </View>
            <Text className="mt-2 block text-[22rpx] leading-relaxed text-[var(--c-muted)]">
              {effectiveHoldChoice === "later"
                ? "后厨先不制作；想上时在「订单」页通知服务员，确认后开始制作。"
                : "提交后后厨立即开始制作。"}
            </Text>
          </View>
          <View className="mt-5 grid grid-cols-2 gap-3">
            <View
              className="c-press c-btn-secondary"
              onClick={() => setSubmitConfirmOpen(false)}
            >
              <Text>再检查一下</Text>
            </View>
            <View
              className={`c-press c-btn-primary ${showSubmitDisabled ? "opacity-45" : ""}`}
              onClick={() => {
                if (!showSubmitDisabled) void submit();
              }}
            >
              <Text>
                {submitting ? "正在提交…" : payNotice ? "确认提交，去前台付款" : "确认提交"}
              </Text>
            </View>
          </View>
        </View>
      </Sheet>

      <Sheet
        open={clearConfirmOpen}
        title="清空购物车？"
        onClose={() => setClearConfirmOpen(false)}
      >
        <View className="px-5 pb-6 pt-3">
          <Text className="block text-[26rpx] leading-[1.8] text-[var(--c-muted)]">
            将移除同桌共享购物车里的全部 {items.length} 种菜品（共 {cart?.itemCount ?? 0}{" "}
            件），同行的伙伴也会同步看到清空结果。
          </Text>
          <View className="mt-5 grid grid-cols-2 gap-3">
            <View
              className="c-press c-btn-secondary"
              onClick={() => setClearConfirmOpen(false)}
            >
              <Text>取消</Text>
            </View>
            <View
              className={`c-press c-btn-primary ${clearing ? "opacity-45" : ""}`}
              style={{ background: "#8a3328" }}
              onClick={() => {
                if (!clearing) void clearCart();
              }}
            >
              <Text>{clearing ? "清空中…" : "确认清空"}</Text>
            </View>
          </View>
        </View>
      </Sheet>
    </PageRoot>
  );
}
