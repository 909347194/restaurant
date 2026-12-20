import { useRef, useState } from "react";

import { Input, Text, Textarea, View } from "@tarojs/components";
import Taro, { usePullDownRefresh, useRouter, stopPullDownRefresh } from "@tarojs/taro";
import { useQueryClient } from "@tanstack/react-query";

import {
  canSubmitCart,
  cartItemSummary,
  consumerErrorMessage,
  consumerQueryKeys,
  formatMoney,
  newOpId,
  sessionOrderBlockReason,
} from "@restaurant/consumer-core";
import {
  CONSUMER_CART_MAX_QUANTITY,
  CONSUMER_CART_REMARK_MAX_LENGTH,
  CONSUMER_ORDER_REMARK_MAX_LENGTH,
  type ConsumerCart,
} from "@restaurant/shared";

import { consumerApi } from "@/shared/api";
import { toast } from "@/shared/lib/toast";
import { BottomSheet } from "@/shared/ui/bottom-sheet";
import { PageRoot } from "@/shared/ui/page-root";
import { QuantityStepper } from "@/shared/ui/quantity-stepper";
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
  const [submitting, setSubmitting] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false);
  const pendingOrderOpIdRef = useRef<string | null>(null);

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

  function setCart(next: ConsumerCart): void {
    queryClient.setQueryData(consumerQueryKeys.cart(sessionId), next);
    pendingOrderOpIdRef.current = null;
  }

  async function mutateItem(itemId: string, action: () => Promise<ConsumerCart>): Promise<void> {
    if (busyItemIds.has(itemId)) return;
    setBusyItemIds((current) => new Set(current).add(itemId));
    try {
      setCart(await action());
    } catch (error) {
      toast(error instanceof Error ? error.message : "操作失败，请重试");
      void cartQuery.refetch();
      void sessionQuery.refetch();
    } finally {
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
    if (clearing || items.length === 0) return;
    setClearConfirmOpen(false);
    setClearing(true);
    try {
      setCart(await consumerApi.clearCart(token, newOpId()));
      toast("已清空购物车");
    } catch (error) {
      toast(error instanceof Error ? error.message : "清空失败");
      void cartQuery.refetch();
    } finally {
      setClearing(false);
    }
  }

  async function submit(): Promise<void> {
    if (submitting) return;
    const current = cart;
    if (!current || !canSubmitCart(current)) return;
    if (!canOrder) {
      toast(blockReason || "当前暂不可下单");
      return;
    }
    setSubmitting(true);
    if (!pendingOrderOpIdRef.current) pendingOrderOpIdRef.current = newOpId();
    try {
      const remark = orderRemark.trim();
      const result = await consumerApi.submitOrder(token, {
        opId: pendingOrderOpIdRef.current,
        ...(remark ? { remark } : {}),
      });
      pendingOrderOpIdRef.current = null;
      queryClient.setQueryData(consumerQueryKeys.session(sessionId), result.session);
      void queryClient.invalidateQueries({ queryKey: consumerQueryKeys.cart(sessionId) });
      void queryClient.invalidateQueries({ queryKey: consumerQueryKeys.session(sessionId) });
      void queryClient.invalidateQueries({ queryKey: consumerQueryKeys.menu(sessionId) });
      const payLater = result.session.settings.orderTiming === "ON_PAY";
      toast(payLater ? "订单已提交，请到收银台付款" : "下单成功，后厨已收到", "success");
      void Taro.redirectTo({
        url: `/modules/orders/index?sessionId=${sessionId}&submitted=1`,
      });
    } catch (error) {
      const message = consumerErrorMessage(
        undefined,
        error instanceof Error ? error.message : undefined,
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
          <Text className="text-[12.5px] leading-relaxed text-amber-800">{blockReason}</Text>
        </View>
      ) : null}

      <View className="px-4 pt-3">
        <View className="flex items-center gap-2 rounded-2xl bg-[var(--c-primary-weak)] px-3.5 py-2.5">
          <View className="h-2 w-2 shrink-0 rounded-full bg-[var(--c-primary)]" />
          <Text className="text-[12px] text-[var(--c-primary)]">
            同桌共享购物车，伙伴加入或修改会实时同步
          </Text>
        </View>

        {/* 售罄/不可用提示 */}
        {unavailableItems.length > 0 ? (
          <View className="mt-3 rounded-2xl border border-red-200 bg-red-50 px-4 py-3">
            <Text className="block text-[13px] font-semibold text-red-700">
              以下菜品已售罄或暂不可点，请移除后提交
            </Text>
            <View className="mt-2 flex flex-col gap-1">
              {unavailableItems.map((item) => (
                <Text key={item.id} className="text-[12px] leading-relaxed text-red-700">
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
            <View className="flex h-16 w-16 items-center justify-center rounded-full bg-[var(--c-surface-2)] text-[24px] font-bold text-[var(--c-muted)]">
              <Text>袋</Text>
            </View>
            <Text className="mt-4 block text-[16px] font-semibold">购物车还是空的</Text>
            <Text className="mt-1 block text-[13px] text-[var(--c-muted)]">
              去菜单挑几道喜欢的菜吧
            </Text>
            <View
              className="c-press mt-5 rounded-full bg-[var(--c-primary)] px-6 py-2.5"
              onClick={goMenu}
            >
              <Text className="text-[14px] font-semibold text-[var(--c-on-primary)]">去点菜</Text>
            </View>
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
                        <View className="flex items-center gap-1.5">
                          <Text className="truncate text-[15px] font-semibold">
                            {item.goodsName}
                          </Text>
                          {!item.available ? (
                            <Text className="shrink-0 rounded-full bg-red-100 px-1.5 py-0.5 text-[10px] font-medium text-red-600">
                              {item.unavailableReason || "不可点"}
                            </Text>
                          ) : null}
                        </View>
                        {cartItemSummary(item) ? (
                          <Text className="mt-1 block truncate text-[12px] text-[var(--c-muted)]">
                            {cartItemSummary(item)}
                          </Text>
                        ) : null}
                        {item.remark && editingId !== item.id ? (
                          <Text className="mt-1 block text-[12px] text-[var(--c-muted)]">
                            备注：{item.remark}
                          </Text>
                        ) : null}
                      </View>
                      <View
                        className={`c-press flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[15px] ${
                          busy ? "opacity-40" : ""
                        }`}
                        onClick={() => {
                          if (!busy) removeItem(item.id);
                        }}
                      >
                        <Text className="text-[var(--c-muted)]">🗑</Text>
                      </View>
                    </View>

                    {/* 行备注编辑 */}
                    {editingId === item.id ? (
                      <View className="mt-2.5 flex items-center gap-2">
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
                          className="min-w-0 flex-1 rounded-xl bg-[var(--c-surface-2)] px-3 py-2 text-[13px]"
                        />
                        <View
                          className="c-press shrink-0 rounded-xl bg-[var(--c-primary)] px-3.5 py-2"
                          onClick={() => saveRemark(item.id)}
                        >
                          <Text className="text-[12.5px] font-semibold text-[var(--c-on-primary)]">
                            保存
                          </Text>
                        </View>
                      </View>
                    ) : null}

                    <View className="mt-3 flex items-center justify-between">
                      <View>
                        <Text className="block text-[15px] font-bold text-[var(--c-primary)]">
                          {formatMoney(item.lineAmount)}
                        </Text>
                        <Text className="mt-0.5 block text-[11px] text-[var(--c-muted)]">
                          单价 {formatMoney(item.unitPrice)}
                        </Text>
                      </View>
                      <View className="flex items-center gap-2">
                        {editingId !== item.id ? (
                          <View
                            className="c-press rounded-full bg-[var(--c-surface-2)] px-2.5 py-1.5"
                            onClick={() => startEditRemark(item.id, item.remark)}
                          >
                            <Text className="text-[11.5px] text-[var(--c-muted)]">
                              {item.remark ? "改备注" : "加备注"}
                            </Text>
                          </View>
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
                <Text className="text-[13.5px] font-semibold">整单备注</Text>
                <Text className="text-[11px] text-[var(--c-muted)]">
                  {orderRemark.length}/{CONSUMER_ORDER_REMARK_MAX_LENGTH}
                </Text>
              </View>
              <Textarea
                value={orderRemark}
                maxlength={CONSUMER_ORDER_REMARK_MAX_LENGTH}
                onInput={(event) =>
                  setOrderRemark(event.detail.value.slice(0, CONSUMER_ORDER_REMARK_MAX_LENGTH))
                }
                placeholder="如：一起上菜、忌口等（选填）"
                className="mt-2 w-full rounded-xl bg-[var(--c-surface-2)] px-3.5 py-2.5 text-[13.5px]"
                style={{ width: "100%", height: "64px" }}
              />
            </View>

            <View className="c-press mt-4 flex items-center justify-center rounded-full bg-[var(--c-surface)] py-2.5 shadow-sm" onClick={() => setClearConfirmOpen(true)}>
              <Text className="text-[12.5px] font-medium text-[var(--c-muted)]">清空购物车</Text>
            </View>
          </>
        )}
      </View>

      {/* 底部提交栏 */}
      {cart && items.length > 0 ? (
        <View className="c-glass-header fixed inset-x-0 bottom-0 z-30 px-4 pb-5 pt-3">
          <View className="mb-2 flex items-end justify-between px-1">
            <Text className="text-[12.5px] text-[var(--c-muted)]">
              共 {cart.itemCount} 件{unavailableItems.length > 0 ? " · 含不可点菜品" : ""}
            </Text>
            <Text className="text-[19px] font-bold text-[var(--c-primary)]">
              合计 {formatMoney(cart.totalAmount)}
            </Text>
          </View>
          <View
            className={`c-press flex w-full items-center justify-center rounded-full py-3.5 shadow-lg ${
              showSubmitDisabled
                ? "bg-[var(--c-surface-2)] text-[var(--c-muted)] opacity-45"
                : "bg-[var(--c-primary)] text-[var(--c-on-primary)]"
            }`}
            onClick={() => {
              if (!showSubmitDisabled) void submit();
            }}
          >
            <Text className="text-[15px] font-semibold">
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

      {/* 清空确认 */}
      <BottomSheet
        open={clearConfirmOpen}
        title="清空购物车？"
        onClose={() => setClearConfirmOpen(false)}
      >
        <View className="px-5 pb-6 pt-3">
          <Text className="block text-[13.5px] leading-relaxed text-[var(--c-muted)]">
            将移除同桌共享购物车里的全部 {items.length} 种菜品（共 {cart?.itemCount ?? 0}{" "}
            件），同行的伙伴也会同步看到清空结果。
          </Text>
          <View className="mt-5 grid grid-cols-2 gap-2.5">
            <View
              className="c-press flex items-center justify-center rounded-full bg-[var(--c-surface-2)] py-3"
              onClick={() => setClearConfirmOpen(false)}
            >
              <Text className="text-[14px] font-medium">取消</Text>
            </View>
            <View
              className={`c-press flex items-center justify-center rounded-full bg-red-600 py-3 shadow-md ${
                clearing ? "opacity-50" : ""
              }`}
              onClick={() => {
                if (!clearing) void clearCart();
              }}
            >
              <Text className="text-[14px] font-semibold text-white">
                {clearing ? "清空中…" : "确认清空"}
              </Text>
            </View>
          </View>
        </View>
      </BottomSheet>
    </PageRoot>
  );
}