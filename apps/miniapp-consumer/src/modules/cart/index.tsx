import { useEffect, useRef, useState } from "react";

import { ScrollView, Text, Textarea, View } from "@tarojs/components";
import Taro, { usePullDownRefresh, useRouter, stopPullDownRefresh } from "@tarojs/taro";
import { useQueryClient } from "@tanstack/react-query";

import {
  ConsumerApiError,
  canSubmitCart,
  cartItemSummary,
  consumerErrorMessage,
  consumerQueryKeys,
  formatMoney,
  newOpId,
  orderTimingNotice,
  sessionOrderBlockReason,
} from "@restaurant/consumer-core";
import {
  CONSUMER_CART_MAX_QUANTITY,
  CONSUMER_CART_REMARK_MAX_LENGTH,
  CONSUMER_ORDER_REMARK_MAX_LENGTH,
} from "@restaurant/shared/constants";
import type {
  ConsumerCart,
} from "@restaurant/shared";

import { GlyphIcon } from "@/shared/ui/glyph-icon";
import { consumerApi, track } from "@/shared/api";
import { toast } from "@/shared/lib/toast";
import { Badge, Button, Input, QuantityStepper, Sheet } from "@restaurant/ui-react";

import { PageRoot } from "@/shared/ui/page-root";

import { ErrorView, LoadingView } from "@/shared/ui/states";

import { useInvalidateOnShow, useSessionQueries } from "@/modules/session/use-session-queries";

export default function CartPage() {
  const { params } = useRouter();
  const sessionId = params.sessionId ?? "";
  const queryClient = useQueryClient();
  const { token, hydrated, sessionQuery, cartQuery, session, orderable } =
    useSessionQueries(sessionId);

  const [orderRemark, setOrderRemark] = useState("");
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
      const result = await consumerApi.submitOrder(token, {
        opId: pendingOrderOpIdRef.current,
        ...(remark ? { remark } : {}),
      });
      pendingOrderOpIdRef.current = null;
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
        payLater ? "订单已提交，请到前台付款，付款后开始制作" : "下单成功，后厨已收到",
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

  const canSubmit = cart ? canSubmitCart(cart) : false;
  const showSubmitDisabled = submitting || !canSubmit || !canOrder;

  return (
    <PageRoot theme={session?.store ?? "CLASSIC"} className="pb-40">
      {/* 提示区 */}
      {!canOrder && session ? (
        <View className="mx-4 mt-3 rounded-2xl bg-amber-50 px-3.5 py-3">
          <Text className="text-[26rpx] leading-relaxed text-amber-800">{blockReason}</Text>
        </View>
      ) : null}

      <View className="px-4 pt-3">
        {payNotice ? (
          <View className="mb-3 rounded-2xl bg-amber-50 px-3.5 py-2.5">
            <Text className="text-[26rpx] leading-relaxed text-amber-800">{payNotice}</Text>
          </View>
        ) : null}
        <View className="flex items-center gap-2 rounded-2xl bg-[var(--c-primary-weak)] px-3.5 py-2.5">
          <View className="h-2 w-2 shrink-0 rounded-full bg-[var(--c-primary)]" />
          <Text className="text-[24rpx] text-[var(--c-primary)]">
            同桌共享购物车，伙伴加入或修改会实时同步
          </Text>
        </View>

        {/* 售罄/不可用提示 */}
        {unavailableItems.length > 0 ? (
          <View className="mt-3 rounded-2xl border border-red-200 bg-red-50 px-4 py-3">
            <Text className="block text-[26rpx] font-semibold text-red-700">
              以下菜品已售罄或暂不可点，请移除后提交
            </Text>
            <View className="mt-2 flex flex-col gap-1">
              {unavailableItems.map((item) => (
                <Text key={item.id} className="text-[24rpx] leading-relaxed text-red-700">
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
          <View className="c-card mt-4 flex flex-col items-center px-6 py-14 text-center">
            <View className="flex h-16 w-16 items-center justify-center rounded-full bg-[var(--c-surface-2)] text-[48rpx] font-bold text-[var(--c-muted)]">
              <GlyphIcon name="bag" />
            </View>
            <Text className="mt-4 block text-[32rpx] font-semibold">购物车还是空的</Text>
            <Text className="mt-1 block text-[26rpx] text-[var(--c-muted)]">
              去菜单挑几道喜欢的菜吧
            </Text>
            <Button size="sm" className="mt-5 h-auto px-6 py-2.5 text-[28rpx]" onClick={goMenu}>
              去点菜
            </Button>
          </View>
        ) : (
          <>
            <View className="mt-3 flex flex-col gap-2.5">
              {items.map((item) => {
                const busy = busyItemIds.has(item.id);
                return (
                  <View
                    key={item.id}
                    className={`c-card p-3.5 ${
                      item.available ? "" : "border border-red-200"
                    }`}
                  >
                    <View className="flex items-start justify-between gap-2">
                      <View className="min-w-0 flex-1">
                        <View className="flex flex-wrap items-center gap-1.5">
                          <Text className="truncate text-[30rpx] font-semibold">
                            {item.goodsName}
                          </Text>
                          {item.addedBySelf === false ? (
                            <Badge
                              variant="secondary"
                              className="shrink-0 bg-[var(--c-primary-weak)] px-1.5 py-0.5 text-[24rpx] font-medium text-[var(--c-primary)]"
                            >
                              同桌加的
                            </Badge>
                          ) : item.addedBySelf === true ? (
                            <Badge
                              variant="secondary"
                              className="shrink-0 bg-[var(--c-surface-2)] px-1.5 py-0.5 text-[24rpx] font-medium text-[var(--c-muted)]"
                            >
                              我加的
                            </Badge>
                          ) : null}
                          {!item.available ? (
                            <Badge
                              variant="secondary"
                              className="shrink-0 bg-red-100 px-1.5 py-0.5 text-[24rpx] font-medium text-red-600"
                            >
                              {item.unavailableReason || "不可点"}
                            </Badge>
                          ) : null}
                        </View>
                        {cartItemSummary(item) ? (
                          <Text className="mt-1 block truncate text-[24rpx] text-[var(--c-muted)]">
                            {cartItemSummary(item)}
                          </Text>
                        ) : null}
                        {item.remark && editingId !== item.id ? (
                          <Text className="mt-1 block text-[24rpx] text-[var(--c-muted)]">
                            备注：{item.remark}
                          </Text>
                        ) : null}
                      </View>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="c-hit h-auto shrink-0 px-2 py-1.5 text-[24rpx] font-normal text-muted-foreground"
                        disabled={busy}
                        onClick={() => {
                          if (!busy) removeItem(item.id);
                        }}
                      >
                        删除
                      </Button>
                    </View>

                    {/* 行备注编辑 */}
                    {editingId === item.id ? (
                      <View className="mt-2.5">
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
                          className="h-auto w-full rounded-xl border-0 bg-[var(--c-surface-2)] px-3.5 py-2.5 text-[32rpx]"
                        />
                        <View className="mt-1.5 flex items-center justify-between gap-2">
                          <Text className="text-[24rpx] text-[var(--c-muted)]">
                            {editingRemark.length}/{CONSUMER_CART_REMARK_MAX_LENGTH}
                          </Text>
                          <View className="flex shrink-0 gap-2">
                            <Button
                              variant="secondary"
                              size="sm"
                              className="h-auto rounded-xl px-3.5 py-2 text-[26rpx] font-medium"
                              onClick={() => setEditingId(null)}
                            >
                              取消
                            </Button>
                            <Button
                              size="sm"
                              className="h-auto shrink-0 rounded-xl px-3.5 py-2 text-[26rpx]"
                              onClick={() => saveRemark(item.id)}
                            >
                              保存
                            </Button>
                          </View>
                        </View>
                      </View>
                    ) : null}

                    <View className="mt-3 flex flex-wrap items-center justify-between gap-x-2 gap-y-2">
                      <View>
                        <Text className="block text-[30rpx] font-bold text-[var(--c-primary)]">
                          {formatMoney(item.lineAmount)}
                        </Text>
                        <Text className="mt-0.5 block text-[24rpx] text-[var(--c-muted)]">
                          单价 {formatMoney(item.unitPrice)}
                        </Text>
                      </View>
                      <View className="ml-auto flex shrink-0 items-center gap-2">
                        {editingId !== item.id ? (
                          <Button
                            variant="secondary"
                            size="sm"
                            className="h-auto px-2.5 py-1.5 text-[24rpx] font-normal text-muted-foreground"
                            onClick={() => startEditRemark(item.id, item.remark)}
                          >
                            {item.remark ? "改备注" : "加备注"}
                          </Button>
                        ) : null}
                        <QuantityStepper
                          value={item.quantity}
                          min={1}
                          max={CONSUMER_CART_MAX_QUANTITY}
                          disabled={busy || !item.available}
                          onChange={(next) => updateQuantity(item.id, next)}
                        />
                      </View>
                    </View>
                  </View>
                );
              })}
            </View>

            {/* 整单备注 */}
            <View className="c-card mt-3 p-4">
              <View className="flex items-center justify-between">
                <Text className="text-[28rpx] font-semibold">整单备注</Text>
                <Text className="text-[24rpx] text-[var(--c-muted)]">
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
                className={`mt-2 w-full rounded-xl border bg-[var(--c-surface-2)] px-3.5 py-2.5 text-[28rpx] ${
                  remarkFocused ? "border-[var(--c-primary)]" : "border-transparent"
                }`}
                style={{ width: "100%", minHeight: "128rpx" }}
              />
            </View>

            <Button
              variant="outline"
              className="mt-4 h-auto w-full border-0 bg-[var(--c-surface)] py-2.5 text-[26rpx] font-medium text-muted-foreground shadow-sm"
              onClick={() => setClearConfirmOpen(true)}
            >
              清空购物车
            </Button>
          </>
        )}
      </View>

      {/* 底部提交栏 */}
      {cart && items.length > 0 ? (
        <View className="c-glass-header fixed inset-x-0 bottom-0 z-30 px-4 c-safe-bottom pt-3">
          <View className="mb-2 flex items-end justify-between px-1">
            <Text className="text-[26rpx] text-[var(--c-muted)]">
              共 {cart.itemCount} 件{unavailableItems.length > 0 ? " · 含不可点菜品" : ""}
            </Text>
            <Text className="text-[38rpx] font-bold text-[var(--c-primary)]">
              合计 {formatMoney(cart.totalAmount)}
            </Text>
          </View>
          <Button
            variant={showSubmitDisabled ? "secondary" : "default"}
            className="h-auto w-full py-3.5 text-[30rpx] shadow-lg"
            disabled={showSubmitDisabled}
            onClick={() => {
              if (!showSubmitDisabled) openSubmitConfirm();
            }}
          >
            {submitting
              ? "正在提交…"
              : !canOrder
                ? blockReason || "当前暂不可下单"
                : cart.hasUnavailable
                  ? "请先移除不可点菜品"
                  : "提交订单"}
          </Button>
        </View>
      ) : null}

      {/* 提交确认：同桌共享购物车，提交前核对全桌清单、付款时机与不可点项 */}
      <Sheet
        open={submitConfirmOpen}
        title="确认提交本桌订单"
        onClose={() => setSubmitConfirmOpen(false)}
      >
        <View className="px-5 pb-6 pt-3">
          {payNotice ? (
            <View className="mb-3 rounded-2xl bg-amber-50 px-3.5 py-2.5">
              <Text className="text-[26rpx] leading-relaxed text-amber-800">{payNotice}</Text>
            </View>
          ) : null}
          <Text className="block text-[26rpx] leading-relaxed text-[var(--c-muted)]">
            将提交全桌共享购物车中的全部菜品，同桌伙伴会同步看到这笔订单。
          </Text>
          {unavailableItems.length > 0 ? (
            <View className="mt-3 rounded-2xl border border-red-200 bg-red-50 px-3.5 py-2.5">
              <Text className="text-[24rpx] leading-relaxed text-red-700">
                有菜品刚变为不可点（{unavailableItems.map((item) => item.goodsName).join("、")}
                ），请先返回购物车移除后再提交。
              </Text>
            </View>
          ) : null}
          <ScrollView scrollY className="mt-3 max-h-[440rpx] rounded-2xl bg-[var(--c-surface-2)] p-3">
            <View className="flex flex-col gap-2">
              {items.map((item) => (
                <View key={item.id} className="flex items-start justify-between gap-3">
                  <View className="min-w-0 flex-1">
                    <Text className="block truncate text-[26rpx] font-medium">
                      {item.goodsName} × {item.quantity}
                    </Text>
                    {cartItemSummary(item) ? (
                      <Text className="mt-0.5 block truncate text-[24rpx] text-[var(--c-muted)]">
                        {cartItemSummary(item)}
                      </Text>
                    ) : null}
                    {item.remark ? (
                      <Text className="mt-0.5 block truncate text-[24rpx] text-[var(--c-muted)]">
                        备注：{item.remark}
                      </Text>
                    ) : null}
                  </View>
                  <Text className="shrink-0 text-[26rpx] font-semibold">
                    {formatMoney(item.lineAmount)}
                  </Text>
                </View>
              ))}
            </View>
          </ScrollView>
          <View className="mt-3 flex items-center justify-between px-1">
            <Text className="text-[26rpx] text-[var(--c-muted)]">共 {cart?.itemCount ?? 0} 件</Text>
            <Text className="text-[34rpx] font-bold text-[var(--c-primary)]">
              合计 {formatMoney(cart?.totalAmount ?? 0)}
            </Text>
          </View>
          {orderRemark.trim() ? (
            <Text className="mt-2 block px-1 text-[24rpx] text-[var(--c-muted)]">
              整单备注：{orderRemark.trim()}
            </Text>
          ) : null}
          <View className="mt-5 grid grid-cols-2 gap-2.5">
            <Button
              variant="secondary"
              className="h-auto w-full py-3 text-[28rpx] font-medium"
              onClick={() => setSubmitConfirmOpen(false)}
            >
              再检查一下
            </Button>
            <Button
              className="h-auto w-full py-3 text-[28rpx] shadow-md"
              disabled={showSubmitDisabled}
              onClick={() => {
                if (!showSubmitDisabled) void submit();
              }}
            >
              {submitting ? "正在提交…" : payNotice ? "确认提交，去前台付款" : "确认提交"}
            </Button>
          </View>
        </View>
      </Sheet>

      {/* 清空确认 */}
      <Sheet
        open={clearConfirmOpen}
        title="清空购物车？"
        onClose={() => setClearConfirmOpen(false)}
      >
        <View className="px-5 pb-6 pt-3">
          <Text className="block text-[28rpx] leading-relaxed text-[var(--c-muted)]">
            将移除同桌共享购物车里的全部 {items.length} 种菜品（共 {cart?.itemCount ?? 0}{" "}
            件），同行的伙伴也会同步看到清空结果。
          </Text>
          <View className="mt-5 grid grid-cols-2 gap-2.5">
            <Button
              variant="secondary"
              className="h-auto w-full py-3 text-[28rpx] font-medium"
              onClick={() => setClearConfirmOpen(false)}
            >
              取消
            </Button>
            <Button
              variant="destructive"
              className="h-auto w-full py-3 text-[28rpx] shadow-md"
              loading={clearing}
              disabled={clearing}
              onClick={() => {
                if (!clearing) void clearCart();
              }}
            >
              {clearing ? "清空中…" : "确认清空"}
            </Button>
          </View>
        </View>
      </Sheet>
    </PageRoot>
  );
}