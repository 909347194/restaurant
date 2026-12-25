import { useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Minus, Plus, Receipt, Trash2, X } from "lucide-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { sheetFrameStyle, useResponsive } from "@/src/core/ui/responsive";
import type { GoodsSku, OptionGroup, Order, StoreGoods } from "@restaurant/shared";

import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Text } from "@/components/ui/text";
import { useSessionStore } from "@/src/core/auth/session.store";
import { canUsePos } from "@/src/core/permissions/access";
import { InlineError } from "@/src/core/ui/inline-error";
import { LoadingState } from "@/src/core/ui/loading";
import { formatMoney } from "@/src/shared/format/money";
import { posApi, posKeys } from "@/src/modules/pos/api";
import { PayOrderSheet } from "@/src/modules/pos/components/pay-order-sheet";
import { readableError, shortOrderNo } from "@/src/modules/pos/lib/format";
import { TakeoutOptionSheet } from "../components/takeout-option-sheet";
import {
  addLine,
  buildTakeoutOrderInput,
  cartSummary,
  changeQuantity,
  enabledGroups,
  enabledSkus,
  groupTakeoutMenu,
  hasCustomization,
  isTakeoutOrder,
  normalizeItemRemark,
  setLineRemark,
  TAKEOUT_ITEM_REMARK_MAX,
  takeoutLineKey,
  takeoutMenuables,
  type TakeoutLine,
} from "../lib/takeout-cart";

/**
 * 打包外带「快单」（App 原生，极简版）。
 *
 * 为什么不是 H5：顾客通道的凭证/购物车/下单全绑在桌会话上，外带要复用就得新开外带购物车表、
 * 无会话游客令牌和 H5 `/takeout` 路由。而外带的真实场景是服务员在手机上帮顾客快速开一张打包单，
 * 用员工已有的 `POST /orders`（dineType=TAKEOUT）就能直接落后厨、走同一套打印与日结口径。
 *
 * 范围（MVP 主动收窄，如实标注）：
 * - 只做固定价菜品（称重菜要输入重量，请到收银台开单）；
 * - 规格单选、选项组单选/多选与必选校验都做了（与后端 createOrderInTx 同口径）；
 * - 提交后可立刻收款（复用 PayOrderSheet）；未收款的外带单在页头「待收款外带单」里继续收。
 */
export function TakeoutScreen({ storeId }: { storeId: string }) {
  const insets = useSafeAreaInsets();
  const { isWide } = useResponsive();
  const queryClient = useQueryClient();
  const user = useSessionStore((state) => state.user);
  const canPay = canUsePos(user, "cashier");

  const [cart, setCart] = useState<TakeoutLine[]>([]);
  const [customizing, setCustomizing] = useState<{
    item: StoreGoods;
    skus: GoodsSku[];
    groups: OptionGroup[];
  } | null>(null);
  const [pickingId, setPickingId] = useState<string | null>(null);
  const [pickError, setPickError] = useState<string | null>(null);
  const [cartOpen, setCartOpen] = useState(false);
  const [remark, setRemark] = useState("");
  /** 正在编辑单菜备注的行 key（一次只编辑一行）与草稿 */
  const [editingRemarkKey, setEditingRemarkKey] = useState<string | null>(null);
  const [itemRemarkDraft, setItemRemarkDraft] = useState("");
  const [submitError, setSubmitError] = useState<string | null>(null);
  /** 刚提交成功的外带单（成功浮层展示单号/应收，可直接收款） */
  const [lastOrder, setLastOrder] = useState<Order | null>(null);
  const [payTarget, setPayTarget] = useState<Order | null>(null);

  const goodsQuery = useQuery({
    queryKey: posKeys.storeGoods(storeId),
    queryFn: () => posApi.storeGoods(storeId, { status: "ON_SALE", pageSize: 100, page: 1 }),
    staleTime: 30_000,
  });

  // 分类树：外带菜单按顶级分类分组（旧 goods.category 文本列已移除，分类唯一真相是 categories 树）
  const categoriesQuery = useQuery({
    queryKey: posKeys.categories(),
    queryFn: () => posApi.categories(),
    staleTime: 5 * 60_000,
  });

  // 待收款外带单：仅收银权限才展示（没有 pos:cashier:write 的员工收了款后端也会拒）
  const pendingQuery = useQuery({
    queryKey: posKeys.orders(storeId, "CREATED"),
    queryFn: () => posApi.orders({ storeId, status: "CREATED", pageSize: 50 }),
    enabled: canPay,
    staleTime: 10_000,
  });

  const menu = useMemo(() => takeoutMenuables(goodsQuery.data?.list ?? []), [goodsQuery.data]);
  const pendingTakeout = useMemo(
    () => (pendingQuery.data?.list ?? []).filter(isTakeoutOrder),
    [pendingQuery.data],
  );
  const sections = useMemo(
    () => groupTakeoutMenu(menu, categoriesQuery.data ?? []),
    [menu, categoriesQuery.data],
  );
  const summary = useMemo(() => cartSummary(cart), [cart]);

  const addToCart = (line: TakeoutLine) => {
    setCart((prev) => addLine(prev, line));
    setPickError(null);
  };

  /** 点菜：先看规格/选项；没有就直接加车；有就弹选项浮层（配置按菜品缓存 60 秒） */
  const handlePick = async (item: StoreGoods) => {
    if (pickingId) return;
    setPickError(null);
    setPickingId(item.id);
    try {
      const [skusRaw, groupsRaw] = await Promise.all([
        queryClient.fetchQuery({
          queryKey: posKeys.goodsSkus(item.goodsId),
          queryFn: () => posApi.goodsSkus(item.goodsId),
          staleTime: 60_000,
        }),
        queryClient.fetchQuery({
          queryKey: posKeys.goodsOptionGroups(item.goodsId),
          queryFn: () => posApi.goodsOptionGroups(item.goodsId),
          staleTime: 60_000,
        }),
      ]);
      const skus = enabledSkus(skusRaw);
      const groups = enabledGroups(groupsRaw);
      if (!hasCustomization(skus, groups)) {
        addToCart({
          key: takeoutLineKey({ storeGoodsId: item.id }),
          storeGoodsId: item.id,
          goodsName: item.goods?.name ?? "菜品",
          specText: "",
          unitPrice: item.price,
          quantity: 1,
        });
        return;
      }
      setCustomizing({ item, skus, groups });
    } catch (err) {
      setPickError(readableError(err, "读取菜品规格失败，请重试"));
    } finally {
      setPickingId(null);
    }
  };

  // 落单幂等键：同一份「提交意图」（明细 + 备注）弱网重试复用同一个 clientRequestId，
  // 后端按 (门店, clientRequestId) 去重，第一次已成功但响应丢失时重试返回原单，不重复落单/出单。
  const submitIntentRef = useRef<{ sig: string; key: string } | null>(null);
  const submitMutation = useMutation({
    mutationFn: () => {
      const input = buildTakeoutOrderInput(storeId, cart, remark);
      const sig = JSON.stringify(input);
      if (!submitIntentRef.current || submitIntentRef.current.sig !== sig) {
        submitIntentRef.current = {
          sig,
          key: `takeout:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
        };
      }
      return posApi.createOrder({ ...input, clientRequestId: submitIntentRef.current.key });
    },
    onSuccess: (order) => {
      submitIntentRef.current = null;
      setSubmitError(null);
      setCart([]);
      setRemark("");
      setEditingRemarkKey(null);
      setItemRemarkDraft("");
      setCartOpen(false);
      setLastOrder(order);
      void queryClient.invalidateQueries({ queryKey: posKeys.orders(storeId, "CREATED") });
      void queryClient.invalidateQueries({ queryKey: posKeys.takeoutOrders(storeId) });
    },
    onError: (err) => setSubmitError(readableError(err, "提交外带单失败，请重试")),
  });

  // 页面内的浮层定位基准：弹层只盖内容区（标题栏还在，方便直接点返回/切流程）
  const loading = goodsQuery.isLoading || categoriesQuery.isLoading;
  const loadError = goodsQuery.error ?? categoriesQuery.error;

  return (
    <View className="flex-1">
      <ScrollView
        className="flex-1"
        contentContainerStyle={{ paddingBottom: summary.count > 0 ? 120 : 32 }}
        showsVerticalScrollIndicator={false}
      >
        <View className="px-4">
          {/* 待收款外带单：提交时没来得及收款，或者中途离开了页面，都在这里继续收 */}
          {canPay && pendingTakeout.length > 0 ? (
            <View className="mb-4">
              <Text className="text-foreground mb-2 text-[14px] font-bold">
                待收款外带单（{pendingTakeout.length}）
              </Text>
              <View className="gap-2">
                {pendingTakeout.map((order) => (
                  <View
                    key={order.id}
                    className="border-border/70 bg-card flex-row items-center gap-3 rounded-2xl border p-3.5"
                  >
                    <View className="bg-primary/10 h-9 w-9 items-center justify-center rounded-xl">
                      <Icon as={Receipt} size={17} className="text-primary" />
                    </View>
                    <View className="flex-1">
                      <Text className="text-foreground text-[14px] font-semibold">
                        外带单 #{shortOrderNo(order.orderNo)}
                      </Text>
                      <Text className="text-muted-foreground mt-0.5 text-[12px]">
                        应收 {formatMoney(order.totalAmount)}
                      </Text>
                    </View>
                    <Button size="sm" onPress={() => setPayTarget(order)}>
                      <Text>收款</Text>
                    </Button>
                  </View>
                ))}
              </View>
            </View>
          ) : null}

          {pickError ? (
            <View className="mb-3">
              <InlineError message={pickError} />
            </View>
          ) : null}

          {loading ? (
            <View className="py-10">
              <LoadingState label="正在读取本店在售菜品…" />
            </View>
          ) : loadError ? (
            <View className="gap-3 py-6">
              <InlineError message={readableError(loadError, "菜品加载失败")} />
              <Button
                variant="outline"
                onPress={() => {
                  void goodsQuery.refetch();
                  void categoriesQuery.refetch();
                }}
              >
                <Text>重试</Text>
              </Button>
            </View>
          ) : sections.length === 0 ? (
            <Text className="text-muted-foreground py-10 text-center text-[13px]">
              本店暂无可做外带的在售菜品（称重菜请到收银台开单）。
            </Text>
          ) : (
            sections.map((section) => (
              <View key={section.id} className="mb-4">
                <Text className="text-foreground mb-2 text-[14px] font-bold">{section.title}</Text>
                <View className="gap-2">
                  {section.items.map((item) => (
                    <View
                      key={item.id}
                      className="border-border/70 bg-card flex-row items-center gap-3 rounded-2xl border p-3.5"
                    >
                      <View className="flex-1">
                        <Text className="text-foreground text-[15px] font-semibold">
                          {item.goods?.name}
                        </Text>
                        <Text className="text-muted-foreground mt-0.5 text-[12px]">
                          {formatMoney(item.price)} / {item.goods?.unit}
                          {pickingId === item.id ? " · 读取规格中…" : ""}
                        </Text>
                      </View>
                      {/* 只有加号才算选中：菜行本身不响应点击，避免滑列表/看菜单时误加菜 */}
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`将${item.goods?.name ?? "菜品"}加入外带车`}
                        accessibilityState={{ disabled: pickingId !== null }}
                        disabled={pickingId !== null}
                        hitSlop={8}
                        onPress={() => void handlePick(item)}
                        className={`bg-primary h-11 w-11 items-center justify-center rounded-full active:opacity-80 ${
                          pickingId !== null ? "opacity-50" : ""
                        }`}
                      >
                        <Icon as={Plus} size={20} className="text-primary-foreground" />
                      </Pressable>
                    </View>
                  ))}
                </View>
              </View>
            ))
          )}

          <Text className="text-muted-foreground mt-2 px-1 text-[11px] leading-4">
            外带单不占桌台、不进桌会话，提交后直接下后厨；称重菜、已沽清菜品请在收银台开单。
          </Text>
        </View>
      </ScrollView>

      {/* 底部外带车条：有菜才出现 */}
      {summary.count > 0 ? (
        <View
          className="border-border/70 bg-card absolute bottom-0 left-0 right-0 flex-row items-center gap-3 border-t px-4 pt-3"
          style={{ paddingBottom: Math.max(insets.bottom, 10) + 4 }}
        >
          <View className="flex-1">
            <Text className="text-foreground text-[15px] font-bold">共 {summary.count} 件</Text>
            <Text className="text-muted-foreground text-[12px]">
              合计 {formatMoney(summary.total)}
            </Text>
          </View>
          <Button size="lg" onPress={() => setCartOpen(true)}>
            <Text>去提交外带单</Text>
          </Button>
        </View>
      ) : null}

      {/* 规格/选项浮层 */}
      {customizing ? (
        <TakeoutOptionSheet
          item={customizing.item}
          skus={customizing.skus}
          groups={customizing.groups}
          onClose={() => setCustomizing(null)}
          onConfirm={(line) => {
            addToCart(line);
            setCustomizing(null);
          }}
        />
      ) : null}

      {/* 外带车浮层：改数量、备注、提交 */}
      {cartOpen ? (
        <View className="absolute inset-0 z-20 justify-end">
          <Pressable
            className="absolute inset-0 bg-black/40"
            accessibilityLabel="关闭外带车"
            onPress={
              submitMutation.isPending
                ? undefined
                : () => {
                    setEditingRemarkKey(null);
                    setCartOpen(false);
                  }
            }
          />
          <View
            className="bg-card rounded-t-3xl px-5 pt-5"
            style={[
              { paddingBottom: Math.max(insets.bottom, 12) + 10, maxHeight: "86%" },
              sheetFrameStyle(isWide, insets.bottom),
            ]}
          >
            <View className="flex-row items-start justify-between">
              <View className="flex-1">
                <Text className="text-foreground text-[17px] font-bold">
                  外带车 · 共 {summary.count} 件
                </Text>
                <Text className="text-muted-foreground mt-0.5 text-[12px]">
                  金额以提交后服务端计算为准
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="关闭外带车"
                disabled={submitMutation.isPending}
                onPress={() => {
                  setEditingRemarkKey(null);
                  setCartOpen(false);
                }}
                className="bg-muted h-9 w-9 items-center justify-center rounded-full active:opacity-80"
              >
                <Icon as={X} size={18} className="text-foreground" />
              </Pressable>
            </View>

            <ScrollView
              className="mt-3"
              style={{ maxHeight: 360 }}
              showsVerticalScrollIndicator={false}
            >
              <View className="gap-2">
                {cart.map((line) => {
                  const editing = editingRemarkKey === line.key;
                  return (
                    <View
                      key={line.key}
                      className="border-border/70 bg-background gap-2 rounded-2xl border p-3"
                    >
                      <View className="flex-row items-center gap-3">
                        <View className="flex-1">
                          <Text className="text-foreground text-[14px] font-semibold">
                            {line.goodsName}
                          </Text>
                          <Text className="text-muted-foreground mt-0.5 text-[12px]">
                            {line.specText ? `${line.specText} · ` : ""}
                            {formatMoney(line.unitPrice)}
                          </Text>
                          {line.remark ? (
                            <Text className="text-warning mt-0.5 text-[11px]">
                              备注：{line.remark}
                            </Text>
                          ) : null}
                        </View>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`${line.remark ? "改" : "加"}${line.goodsName}的备注`}
                          disabled={submitMutation.isPending}
                          hitSlop={6}
                          onPress={() => {
                            if (editing) {
                              setEditingRemarkKey(null);
                              return;
                            }
                            setEditingRemarkKey(line.key);
                            setItemRemarkDraft(line.remark ?? "");
                          }}
                          className="bg-muted h-8 items-center justify-center rounded-full px-2.5 active:opacity-80"
                        >
                          <Text className="text-foreground text-[11px] font-medium">
                            {line.remark ? "改备注" : "＋备注"}
                          </Text>
                        </Pressable>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`减少${line.goodsName}`}
                          disabled={submitMutation.isPending}
                          hitSlop={4}
                          onPress={() => {
                            setCart((prev) => changeQuantity(prev, line.key, -1));
                            if (editing) setEditingRemarkKey(null);
                          }}
                          className="bg-muted h-8 w-8 items-center justify-center rounded-full active:opacity-80"
                        >
                          <Icon
                            as={line.quantity <= 1 ? Trash2 : Minus}
                            size={15}
                            className="text-foreground"
                          />
                        </Pressable>
                        <Text className="text-foreground w-6 text-center text-[15px] font-bold">
                          {line.quantity}
                        </Text>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`增加${line.goodsName}`}
                          disabled={submitMutation.isPending}
                          hitSlop={4}
                          onPress={() => setCart((prev) => changeQuantity(prev, line.key, 1))}
                          className="bg-primary h-8 w-8 items-center justify-center rounded-full active:opacity-80"
                        >
                          <Icon as={Plus} size={15} className="text-primary-foreground" />
                        </Pressable>
                      </View>

                      {editing ? (
                        <View className="border-border/60 border-t pt-2">
                          <Input
                            value={itemRemarkDraft}
                            onChangeText={(text) =>
                              setItemRemarkDraft(text.slice(0, TAKEOUT_ITEM_REMARK_MAX))
                            }
                            placeholder="只对这一道菜，例如：不要葱、少辣"
                            accessibilityLabel={`${line.goodsName}的单菜备注`}
                            maxLength={TAKEOUT_ITEM_REMARK_MAX}
                            editable={!submitMutation.isPending}
                            autoFocus
                          />
                          <View className="mt-2 flex-row justify-end gap-2">
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={submitMutation.isPending}
                              onPress={() => {
                                setEditingRemarkKey(null);
                                setItemRemarkDraft("");
                              }}
                            >
                              <Text>取消</Text>
                            </Button>
                            <Button
                              size="sm"
                              disabled={submitMutation.isPending}
                              onPress={() => {
                                const next = normalizeItemRemark(itemRemarkDraft);
                                setCart((prev) => setLineRemark(prev, line.key, next));
                                setEditingRemarkKey(null);
                                setItemRemarkDraft("");
                              }}
                            >
                              <Text>保存备注</Text>
                            </Button>
                          </View>
                        </View>
                      ) : null}
                    </View>
                  );
                })}
              </View>
            </ScrollView>

            <Text className="text-foreground mt-3 text-[13px] font-semibold">备注（选填）</Text>
            <Input
              className="mt-2"
              value={remark}
              onChangeText={(text) => {
                setRemark(text.slice(0, 200));
                setSubmitError(null);
              }}
              placeholder="例如：少辣、打包两份餐具"
              accessibilityLabel="外带备注"
              editable={!submitMutation.isPending}
            />

            {submitError ? <InlineError message={submitError} /> : null}

            <View className="mt-4 flex-row items-center justify-between">
              <View>
                <Text className="text-muted-foreground text-[12px]">合计（预估）</Text>
                <Text className="text-foreground text-[20px] font-bold">
                  {formatMoney(summary.total)}
                </Text>
              </View>
              <Button
                size="lg"
                disabled={cart.length === 0 || submitMutation.isPending}
                onPress={() => submitMutation.mutate()}
              >
                <Text>{submitMutation.isPending ? "正在提交…" : "提交外带单"}</Text>
              </Button>
            </View>
          </View>
        </View>
      ) : null}

      {/* 下单成功浮层：单号 + 应收 + 立刻收款 / 继续点单 */}
      {lastOrder ? (
        <View className="absolute inset-0 z-20 justify-end">
          <Pressable
            className="absolute inset-0 bg-black/40"
            accessibilityLabel="关闭下单结果"
            onPress={() => setLastOrder(null)}
          />
          <View
            className="bg-card rounded-t-3xl px-5 pt-5"
            style={[
              { paddingBottom: Math.max(insets.bottom, 12) + 10 },
              sheetFrameStyle(isWide, insets.bottom),
            ]}
          >
            <Text className="text-foreground text-[17px] font-bold">外带单已下后厨</Text>
            <Text className="text-muted-foreground mt-1 text-[13px]">
              单号 {lastOrder.orderNo} · 应收 {formatMoney(lastOrder.totalAmount)}
            </Text>
            <View className="mt-4 flex-row gap-3">
              <Button variant="outline" className="flex-1" onPress={() => setLastOrder(null)}>
                <Text>继续点单</Text>
              </Button>
              {canPay ? (
                <Button className="flex-1" onPress={() => setPayTarget(lastOrder)}>
                  <Text>收款 {formatMoney(lastOrder.totalAmount)}</Text>
                </Button>
              ) : null}
            </View>
            {!canPay ? (
              <Text className="text-muted-foreground mt-3 text-[12px]">
                你没有收款权限：请顾客到收银台付款（报单号即可）。
              </Text>
            ) : null}
          </View>
        </View>
      ) : null}

      {/* 收款浮层复用桌台详情同一份（口径与后端 payOrderSchema 一致） */}
      {payTarget ? (
        <PayOrderSheet
          order={payTarget}
          onClose={() => setPayTarget(null)}
          onPaid={(paid) => {
            setPayTarget(null);
            setLastOrder((prev) => (prev?.id === paid.id ? null : prev));
            void queryClient.invalidateQueries({ queryKey: posKeys.orders(storeId, "CREATED") });
            void queryClient.invalidateQueries({ queryKey: posKeys.takeoutOrders(storeId) });
          }}
        />
      ) : null}
    </View>
  );
}
