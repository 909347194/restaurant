import { useEffect, useMemo, useRef, useState } from "react";

import { ScrollView, Text, View } from "@tarojs/components";
import Taro, { usePageScroll, usePullDownRefresh, useRouter, stopPullDownRefresh } from "@tarojs/taro";
import { useQueryClient } from "@tanstack/react-query";

import {
  canSubmitCart,
  consumerErrorMessage,
  consumerQueryKeys,
  customerOrderStatusLabel,
  formatMoney,
  groupConsumerMenu,
  needsOptionSheet,
  newOpId,
  orderTimingNotice,
  resolveTemplate,
  sessionOrderBlockReason,
} from "@restaurant/consumer-core";
import { TABLE_SESSION_PARTY_SIZE_MAX } from "@restaurant/shared/constants";
import type { ConsumerCart, ConsumerMenuItem } from "@restaurant/shared";

import { Button, Input, Sheet } from "@restaurant/ui-react";

import { GlyphIcon } from "@/shared/ui/glyph-icon";
import { storageAdapter } from "@/platform/storage";

import { consumerApi, track } from "@/shared/api";
import { toast } from "@/shared/lib/toast";
import { PageRoot } from "@/shared/ui/page-root";
import { EmptyView, ErrorView, LoadingView } from "@/shared/ui/states";

import { MenuItemCard } from "./components/menu-item-card";
import { OptionSheet, type OptionSheetAddPayload } from "./components/option-sheet";
import { useInvalidateOnShow, useSessionQueries } from "@/modules/session/use-session-queries";

const ANNOUNCEMENT_STORAGE_PREFIX = "consumer_miniapp:announcement:";
const QUICK_PARTY_SIZES = [1, 2, 3, 4, 5, 6, 8, 10, 12];

export default function MenuPage() {
  const { params } = useRouter();
  const sessionId = params.sessionId ?? "";
  const queryClient = useQueryClient();

  const { token, hydrated, sessionQuery, menuQuery, cartQuery, session, orderable, realtimeStatus } =
    useSessionQueries(sessionId);
  const menu = menuQuery.data ?? null;
  const cart = cartQuery.data ?? null;

  const [activeCategory, setActiveCategory] = useState("all");
  const [sheetItem, setSheetItem] = useState<ConsumerMenuItem | null>(null);
  const [sheetSubmitting, setSheetSubmitting] = useState(false);
  const [addingIds, setAddingIds] = useState<Set<string>>(new Set());
  const [announcementDismissed, setAnnouncementDismissed] = useState(() =>
    Boolean(storageAdapter.getItem(`${ANNOUNCEMENT_STORAGE_PREFIX}${sessionId}`)),
  );
  const [callingStaff, setCallingStaff] = useState(false);
  const callingStaffRef = useRef(false);
  const [partyEditOpen, setPartyEditOpen] = useState(false);
  const [partyDraft, setPartyDraft] = useState(2);
  const [partyCustom, setPartyCustom] = useState("");
  const [useCustomParty, setUseCustomParty] = useState(false);
  const [partySaving, setPartySaving] = useState(false);
  const partySavingRef = useRef(false);
  const menuViewedRef = useRef(false);
  const effectivePartyDraft = (() => {
    if (!useCustomParty) return partyDraft;
    const value = Number(partyCustom);
    if (!Number.isInteger(value) || value < 1 || value > TABLE_SESSION_PARTY_SIZE_MAX) return null;
    return value;
  })();
  const partyCustomInvalid =
    useCustomParty && partyCustom.trim() !== "" && effectivePartyDraft === null;

  const manualLockUntilRef = useRef(0);
  const lastSpyAtRef = useRef(0);
  const sheetItemRef = useRef<ConsumerMenuItem | null>(null);
  sheetItemRef.current = sheetItem;
  // 同步在途锁：React setState 在下一次渲染才生效，连续点击时用 ref 先挡住
  const addingIdsRef = useRef<Set<string>>(new Set());
  const sheetSubmittingRef = useRef(false);
  // 加购幂等键重试缓存：网络超时但服务端已落库时，同配置重试复用 opId，避免重复累加数量
  const failedAddOpsRef = useRef<Map<string, string>>(new Map());

  useInvalidateOnShow(sessionId, true);

  usePullDownRefresh(() => {
    if (!sessionId) {
      void stopPullDownRefresh();
      return;
    }
    void queryClient
      .invalidateQueries({ queryKey: consumerQueryKeys.all(sessionId) })
      .then(() => Promise.all([sessionQuery.refetch(), menuQuery.refetch(), cartQuery.refetch()]))
      .finally(() => {
        void stopPullDownRefresh();
      });
  });

  // 菜单轮询/刷新后，同步已打开弹层里的菜品（沽清、改名、改价能即时反映，但不清空用户已选规格）
  useEffect(() => {
    const opened = sheetItemRef.current;
    if (!opened || !menu) return;
    const updated = menu.items.find((item) => item.storeGoodsId === opened.storeGoodsId);
    if (updated) {
      if (updated !== opened) setSheetItem(updated);
    } else {
      setSheetItem(null);
    }
  }, [menu]);

  useEffect(() => {
    if (!menu || menuViewedRef.current) return;
    menuViewedRef.current = true;
    track("menu_viewed", { itemCount: menu.items.length }, token);
  }, [menu, token]);

  const storeName = session?.store.name ?? "";
  const tableName = session?.tableName ?? "";
  useEffect(() => {
    if (!storeName || !tableName) return;
    void Taro.setNavigationBarTitle({ title: `${storeName} · ${tableName}` });
  }, [storeName, tableName]);

  const template = resolveTemplate(session?.store.templateKey);
  const isGroupTemplate = template.layout === "group";
  const storeHeroTitle = session?.store.heroTitle?.trim() || "";

  const groups = useMemo(() => (menu ? groupConsumerMenu(menu) : []), [menu]);

  const cartDisabledReason = session ? sessionOrderBlockReason(session, "compact") : "";

  // 滚动联动高亮：节流查询各分类区块位置；点击分类后的短暂锁定避免高亮抖动
  usePageScroll(({ scrollTop }) => {
    if (!groups.length) return;
    if (Date.now() < manualLockUntilRef.current) return;
    if (Date.now() - lastSpyAtRef.current < 150) return;
    lastSpyAtRef.current = Date.now();
    if (scrollTop < 24) {
      if (activeCategory !== "all") setActiveCategory("all");
      return;
    }
    const query = Taro.createSelectorQuery();
    query.selectAll(".menu-section").boundingClientRect();
    query.exec((res) => {
      const rects = res?.[0] as Array<{ top: number }> | undefined;
      if (!rects?.length) return;
      let current = "all";
      rects.forEach((rect, index) => {
        if (rect && rect.top <= 150) {
          const group = groups[index];
          if (group) current = group.id;
        }
      });
      if (activeCategory !== current) setActiveCategory(current);
    });
  });

  function scrollToCategory(id: string): void {
    setActiveCategory(id);
    manualLockUntilRef.current = Date.now() + 800;
    if (id === "all") {
      void Taro.pageScrollTo({ scrollTop: 0, duration: 250 });
      return;
    }
    const query = Taro.createSelectorQuery();
    query.select(`#menu-section-${id}`).boundingClientRect();
    query.selectViewport().scrollOffset();
    query.exec((res) => {
      const rect = res?.[0] as { top: number } | null | undefined;
      const viewport = res?.[1] as { scrollTop: number } | null | undefined;
      if (!rect || !viewport) return;
      const top = Math.max(0, rect.top + viewport.scrollTop - 96);
      void Taro.pageScrollTo({ scrollTop: top, duration: 250 });
    });
  }

  function dismissAnnouncement(): void {
    setAnnouncementDismissed(true);
    storageAdapter.setItem(`${ANNOUNCEMENT_STORAGE_PREFIX}${sessionId}`, "1");
  }

  function setCartCache(next: ConsumerCart): void {
    queryClient.setQueryData(consumerQueryKeys.cart(sessionId), next);
  }

  function addPayloadKey(input: {
    storeGoodsId: string;
    skuId?: string;
    optionIds?: string[];
    quantity: number;
    remark?: string;
  }): string {
    return JSON.stringify([
      input.storeGoodsId,
      input.skuId ?? "",
      [...(input.optionIds ?? [])].sort(),
      input.quantity,
      input.remark ?? "",
    ]);
  }

  function retryableAddOpId(key: string): string {
    const existing = failedAddOpsRef.current.get(key);
    if (existing) return existing;
    const opId = newOpId();
    failedAddOpsRef.current.set(key, opId);
    return opId;
  }

  function markAddSucceeded(key: string): void {
    failedAddOpsRef.current.delete(key);
  }

  async function handleItemClick(item: ConsumerMenuItem): Promise<void> {
    if (!orderable) {
      toast(cartDisabledReason || "当前暂不可点单");
      return;
    }
    if (!item.orderable) {
      toast(item.orderableReason || "该菜品暂不可点");
      return;
    }
    if (needsOptionSheet(item)) {
      setSheetItem(item);
      return;
    }
    if (addingIdsRef.current.has(item.storeGoodsId)) return;
    addingIdsRef.current.add(item.storeGoodsId);
    setAddingIds((current) => new Set(current).add(item.storeGoodsId));
    const firstSku = item.skus[0];
    const payload = {
      storeGoodsId: item.storeGoodsId,
      ...(firstSku ? { skuId: firstSku.id } : {}),
      quantity: 1,
    };
    const opKey = addPayloadKey(payload);
    try {
      const next = await consumerApi.addCartItem(token, {
        opId: retryableAddOpId(opKey),
        ...payload,
      });
      markAddSucceeded(opKey);
      setCartCache(next);
      track("cart_item_added", { storeGoodsId: item.storeGoodsId, quantity: 1, hasOptions: false }, token);
      toast("已加入购物车", "success");
    } catch (error) {
      toast(consumerErrorMessage(undefined, error instanceof Error ? error.message : undefined));
      void cartQuery.refetch();
      void menuQuery.refetch();
    } finally {
      addingIdsRef.current.delete(item.storeGoodsId);
      setAddingIds((current) => {
        const next = new Set(current);
        next.delete(item.storeGoodsId);
        return next;
      });
    }
  }

  async function handleSheetAdd(payload: OptionSheetAddPayload): Promise<void> {
    const item = sheetItemRef.current;
    if (!item || sheetSubmittingRef.current) return;
    sheetSubmittingRef.current = true;
    setSheetSubmitting(true);
    const input = {
      storeGoodsId: item.storeGoodsId,
      ...(payload.skuId ? { skuId: payload.skuId } : {}),
      ...(payload.optionIds.length ? { optionIds: payload.optionIds } : {}),
      quantity: payload.quantity,
      ...(payload.remark ? { remark: payload.remark } : {}),
    };
    const opKey = addPayloadKey(input);
    try {
      const next = await consumerApi.addCartItem(token, {
        opId: retryableAddOpId(opKey),
        ...input,
      });
      markAddSucceeded(opKey);
      setCartCache(next);
      setSheetItem(null);
      track(
        "cart_item_added",
        { storeGoodsId: item.storeGoodsId, quantity: payload.quantity, hasOptions: true },
        token,
      );
      toast("已加入购物车", "success");
    } catch (error) {
      toast(error instanceof Error ? error.message : "加入购物车失败");
      void cartQuery.refetch();
      void menuQuery.refetch();
    } finally {
      sheetSubmittingRef.current = false;
      setSheetSubmitting(false);
    }
  }

  async function callStaff(): Promise<void> {
    if (callingStaffRef.current || !token || !sessionId) return;
    callingStaffRef.current = true;
    setCallingStaff(true);
    try {
      const result = await consumerApi.callStaff(token, {});
      toast(result.deduped ? "已提醒过服务员，请稍候" : "已通知服务员，请稍候", "success");
      track("call_staff", { deduped: result.deduped }, token);
    } catch (error) {
      toast(consumerErrorMessage(undefined, error instanceof Error ? error.message : undefined));
    } finally {
      callingStaffRef.current = false;
      setCallingStaff(false);
    }
  }

  function openPartyEdit(): void {
    if (!session || session.status !== "OPEN") return;
    setPartyDraft(session.partySize);
    setPartyCustom("");
    setUseCustomParty(false);
    setPartyEditOpen(true);
  }

  async function savePartySize(): Promise<void> {
    if (partySavingRef.current || effectivePartyDraft === null || !token) return;
    partySavingRef.current = true;
    setPartySaving(true);
    try {
      const next = await consumerApi.updatePartySize(token, { partySize: effectivePartyDraft });
      queryClient.setQueryData(consumerQueryKeys.session(sessionId), next);
      setPartyEditOpen(false);
      toast("用餐人数已更新", "success");
      track("party_size_updated", { partySize: effectivePartyDraft }, token);
    } catch (error) {
      toast(consumerErrorMessage(undefined, error instanceof Error ? error.message : undefined));
      void sessionQuery.refetch();
    } finally {
      partySavingRef.current = false;
      setPartySaving(false);
    }
  }

  function goCart(): void {
    void Taro.navigateTo({ url: `/modules/cart/index?sessionId=${sessionId}` });
  }

  function goOrders(): void {
    void Taro.navigateTo({ url: `/modules/orders/index?sessionId=${sessionId}` });
  }

  function refreshAll(): void {
    void queryClient.invalidateQueries({ queryKey: consumerQueryKeys.all(sessionId) });
  }

  // ---------- 守卫态 ----------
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
          secondaryLabel="返回首页"
          onSecondary={() => void Taro.switchTab({ url: "/modules/home/index" })}
        />
      </PageRoot>
    );
  }

  if (sessionQuery.isPending && !session) {
    return (
      <PageRoot theme="CLASSIC">
        <LoadingView text="正在进入本桌菜单…" />
      </PageRoot>
    );
  }

  if ((sessionQuery.isError && !session) || !session) {
    return (
      <PageRoot theme="CLASSIC">
        <ErrorView
          title="桌台信息加载失败"
          message="请检查网络后重试"
          actionLabel="重新加载"
          onAction={() => void sessionQuery.refetch()}
          secondaryLabel="重新扫码"
          onSecondary={() => void Taro.redirectTo({ url: "/modules/scan/index" })}
        />
      </PageRoot>
    );
  }

  if (menuQuery.isPending && !menu) {
    return (
      <PageRoot theme={session.store}>
        <LoadingView text="正在加载菜单…" />
      </PageRoot>
    );
  }

  if (menuQuery.isError && !menu) {
    return (
      <PageRoot theme={session.store}>
        <ErrorView
          title="菜单加载失败"
          message="请检查网络后重试"
          actionLabel="重新加载"
          onAction={() => void menuQuery.refetch()}
        />
      </PageRoot>
    );
  }

  if (menu && menu.items.length === 0) {
    return (
      <PageRoot theme={session.store}>
        <EmptyView
          title="门店暂未上架菜品"
          message="请联系服务员获取纸质菜单"
          actionLabel="刷新菜单"
          onAction={refreshAll}
        />
      </PageRoot>
    );
  }

  if (!menu) return null;

  const latestOrder = session.orders.length
    ? session.orders[session.orders.length - 1]
    : undefined;
  const payNotice =
    session.status === "OPEN" ? orderTimingNotice(session.settings.orderTiming) : null;

  return (
    <PageRoot theme={session.store} className="pb-36">
      {/* 门店 / 桌台条 */}
      <View className="px-4 pt-4">
        <View className="flex items-center justify-between gap-3">
          <View className="min-w-0 flex-1">
            <Text className="c-serif block truncate text-[38rpx]">{session.store.name}</Text>
          </View>
          <View className="flex shrink-0 items-center gap-2">
            <View
              className="c-icon-btn c-press c-hit relative h-8 w-8"
              onClick={goOrders}
            >
              <GlyphIcon name="bag" className="text-[28rpx]" />
              {session.orders.length > 0 ? (
                <View className="absolute -right-1 -top-1 flex h-5 min-w-[36rpx] items-center justify-center rounded-full bg-[var(--c-primary)] px-1">
                  <Text className="text-[20rpx] font-semibold leading-none text-[var(--c-on-primary)]">
                    {session.orders.length}
                  </Text>
                </View>
              ) : null}
            </View>
            <View className="c-icon-btn c-press c-hit h-8 w-8" onClick={refreshAll}>
              <GlyphIcon name="refresh" className="text-[28rpx]" />
            </View>
          </View>
        </View>
        <View className="mt-2.5 flex items-center justify-between gap-2 border-t border-[var(--c-border)] pt-2.5">
          <View className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[24rpx] text-[var(--c-muted)]">
            <Text className="c-serif shrink-0 rounded-[10rpx] border border-[var(--c-primary)] px-2 py-0.5 text-[24rpx] font-semibold leading-snug text-[var(--c-primary)]">
              {session.tableName}
            </Text>
            {session.zone ? <Text>{session.zone}</Text> : null}
            {session.status === "OPEN" ? (
              <Text
                className="c-press font-medium text-[var(--c-primary)] underline decoration-dotted underline-offset-4"
                onClick={openPartyEdit}
              >
                {session.partySize}人 · 修改
              </Text>
            ) : (
              <Text>{session.partySize}人</Text>
            )}
            <View className="inline-flex items-center gap-1">
              <View
                className={`h-1.5 w-1.5 rounded-full ${
                  realtimeStatus === "connected" ? "bg-[var(--c-primary)]" : "bg-[var(--c-accent)]"
                }`}
              />
              <Text>同桌实时同步</Text>
            </View>
          </View>
          <Button
            variant="outline"
            size="sm"
            className="c-press h-8 min-h-0 shrink-0 rounded-full border border-[var(--c-border)] bg-[var(--c-surface)] px-3 py-0 text-[23rpx] font-medium text-[var(--c-primary)] shadow-none"
            disabled={callingStaff}
            onClick={() => {
              if (!callingStaff) void callStaff();
            }}
          >
            {callingStaff ? "呼叫中" : "呼叫"}
          </Button>
        </View>
      </View>

      {!orderable ? (
        <View className="c-notice c-notice-warn mx-4 mt-3">
          <View className="min-w-0 flex-1">
            <Text className="block text-[25rpx] leading-relaxed">
              当前{cartDisabledReason || "暂不可点单"}，仍可查看菜单与本桌账单；如需加菜或帮助可呼叫服务员。
            </Text>
            <Button
              variant="outline"
              size="sm"
              className="c-press mt-2 h-auto rounded-[18rpx] border border-[var(--c-primary)] bg-transparent px-3 py-1.5 text-[23rpx] font-semibold text-[var(--c-primary)] shadow-none"
              disabled={callingStaff}
              onClick={() => {
                if (!callingStaff) void callStaff();
              }}
            >
              {callingStaff ? "呼叫中…" : "呼叫服务员"}
            </Button>
          </View>
        </View>
      ) : null}

      {payNotice ? (
        <View className="c-notice c-notice-warn mx-4 mt-3">
          <Text className="text-[25rpx] leading-relaxed">{payNotice}</Text>
        </View>
      ) : null}

      {/* 公告 */}
      {session.settings.announcement && !announcementDismissed ? (
        <View className="mx-4 mt-3 flex items-start gap-2.5 border-y border-[var(--c-border)] py-2.5">
          <View className="mt-1.5 h-6 w-1 shrink-0 rounded-full bg-[var(--c-accent)]" />
          <Text className="line-clamp-2 flex-1 text-[25rpx] leading-relaxed text-[var(--c-text)]">
            {session.settings.announcement}
          </Text>
          <View className="c-press c-hit shrink-0 px-2 text-[var(--c-muted)]" onClick={dismissAnnouncement}>
            <GlyphIcon name="close" className="text-[28rpx]" />
          </View>
        </View>
      ) : null}

      {/* 已下单摘要 */}
      {session.orders.length > 0 && latestOrder ? (
        <View
          className="c-card c-press mx-4 mt-3 flex items-center gap-3 px-4 py-3"
          onClick={goOrders}
        >
          <View className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--c-primary-weak)] text-[var(--c-primary)]">
            <GlyphIcon name="bag" className="text-[26rpx]" />
          </View>
          <View className="min-w-0 flex-1">
            <Text className="block truncate text-[26rpx] font-semibold">
              已下单 {session.orders.length} 轮 · 最新：
              {customerOrderStatusLabel(latestOrder, session.settings.orderTiming)}
            </Text>
            <Text className="mt-1 block text-[23rpx] text-[var(--c-muted)]">
              待付 {formatMoney(session.totals.unpaidAmount)} · 查看本桌订单
            </Text>
          </View>
          <GlyphIcon name="chevron-right" className="text-[26rpx] text-[var(--c-muted)]" />
        </View>
      ) : null}

      {/* 聚餐模板：主视觉条 */}
      {isGroupTemplate ? (
        <View className="c-hero mx-4 mt-3 px-5 py-4">
          <Text className="c-hero-watermark" style={{ right: "24rpx", bottom: "-44rpx", fontSize: "188rpx" }}>
            聚
          </Text>
          <View className="relative flex items-center gap-3.5">
            <View className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[rgba(165,123,69,0.55)]">
              <Text className="c-serif text-[30rpx] text-[var(--c-accent)]">席</Text>
            </View>
            <View className="min-w-0">
              <Text className="c-eyebrow">Gathering Menu</Text>
              <Text className="c-serif mt-1.5 block truncate text-[37rpx] leading-tight text-[var(--c-on-primary)]">
                {storeHeroTitle || template.bannerTitle}
              </Text>
              <Text className="mt-1.5 block text-[22rpx] tracking-[0.06em] text-[var(--c-on-primary)] opacity-70">
                左侧选分类，右侧看菜品 · 同桌购物车实时同步
              </Text>
            </View>
          </View>
        </View>
      ) : null}

      {isGroupTemplate ? (
        /* 聚餐模板：左侧分类栏 + 右侧大图菜品卡 */
        <View className="flex items-start gap-3 px-4 pt-4">
          <View className="flex w-[160rpx] shrink-0 flex-col gap-1 border-r border-[var(--c-border)] pr-2.5">
            <View
              className="c-press c-cat-rail-btn"
              data-active={activeCategory === "all" ? "true" : "false"}
              onClick={() => scrollToCategory("all")}
            >
              <Text className="line-clamp-2 text-[26rpx] font-medium leading-[1.35]">全部</Text>
            </View>
            {groups.map((group) => (
              <View
                key={group.id}
                className="c-press c-cat-rail-btn"
                data-active={activeCategory === group.id ? "true" : "false"}
                onClick={() => scrollToCategory(group.id)}
              >
                <Text className="line-clamp-2 text-[26rpx] font-medium leading-[1.35]">{group.name}</Text>
              </View>
            ))}
          </View>

          <View className="min-w-0 flex-1 flex flex-col gap-6 pb-2">
            {groups.map((group) => (
              <View key={group.id} id={`menu-section-${group.id}`} className="menu-section">
                <View className="mb-3 flex items-center gap-2.5">
                  <Text className="c-menu-section-title">{group.name}</Text>
                  <View className="c-menu-section-rule" />
                  <Text className="c-menu-section-count">{group.items.length} 道</Text>
                </View>
                <View className="flex flex-col gap-3">
                  {group.items.map((item) => (
                    <MenuItemCard
                      key={item.storeGoodsId}
                      item={item}
                      variant="tile"
                      adding={addingIds.has(item.storeGoodsId)}
                      disabled={!orderable}
                      onAdd={() => void handleItemClick(item)}
                    />
                  ))}
                </View>
              </View>
            ))}
            <Text className="block pb-4 pt-1 text-center text-[22rpx] leading-relaxed tracking-[0.04em] text-[var(--c-muted)]">
              菜品价格以提交订单时为准 · 如有疑问请联系服务员
            </Text>
          </View>
        </View>
      ) : (
        /* 快捷点单：横向分类 + 横向图文卡 */
        <>
          <View className="c-glass-header mt-1 py-2.5">
            <ScrollView scrollX showScrollbar={false} className="w-full">
              <View className="inline-flex gap-2 px-4">
                <View
                  className="c-press c-cat-pill"
                  data-active={activeCategory === "all" ? "true" : "false"}
                  onClick={() => scrollToCategory("all")}
                >
                  <Text className="text-[26rpx] font-medium">全部</Text>
                </View>
                {groups.map((group) => (
                  <View
                    key={group.id}
                    className="c-press c-cat-pill"
                    data-active={activeCategory === group.id ? "true" : "false"}
                    onClick={() => scrollToCategory(group.id)}
                  >
                    <Text className="text-[26rpx] font-medium">{group.name}</Text>
                  </View>
                ))}
              </View>
            </ScrollView>
          </View>

          <View className="flex flex-col gap-7 px-4 pt-5">
            {groups.map((group) => (
              <View key={group.id} id={`menu-section-${group.id}`} className="menu-section">
                <View className="mb-3 flex items-center gap-2.5">
                  <Text className="c-menu-section-title">{group.name}</Text>
                  <View className="c-menu-section-rule" />
                  <Text className="c-menu-section-count">{group.items.length} 道</Text>
                </View>
                <View className="flex flex-col gap-3">
                  {group.items.map((item) => (
                    <MenuItemCard
                      key={item.storeGoodsId}
                      item={item}
                      variant="row"
                      adding={addingIds.has(item.storeGoodsId)}
                      disabled={!orderable}
                      onAdd={() => void handleItemClick(item)}
                    />
                  ))}
                </View>
              </View>
            ))}
            <Text className="block pb-4 pt-1 text-center text-[22rpx] leading-relaxed tracking-[0.04em] text-[var(--c-muted)]">
              菜品价格以提交订单时为准 · 如有疑问请联系服务员
            </Text>
          </View>
        </>
      )}

      {/* 底部悬浮购物车条 */}
      <View className="fixed inset-x-0 bottom-0 z-30 px-4 c-safe-bottom">
        {cart && cart.itemCount > 0 ? (
          <View className="c-cart-float c-press" onClick={goCart}>
            <View className="relative">
              <View className="flex h-10 w-10 items-center justify-center rounded-full border border-[rgba(251,246,236,0.25)] bg-[rgba(251,246,236,0.1)] text-[var(--c-on-primary)]">
                <GlyphIcon name="bag" className="text-[36rpx]" />
              </View>
              <View className="absolute -right-1 -top-1 flex h-[36rpx] min-w-[36rpx] items-center justify-center rounded-full bg-[var(--c-on-primary)] px-1">
                <Text className="text-[20rpx] font-semibold leading-none text-[var(--c-primary)]">
                  {cart.itemCount}
                </Text>
              </View>
            </View>
            <View className="min-w-0 flex-1">
              <Text className="c-serif block text-[36rpx] font-semibold leading-none text-[var(--c-on-primary)]">
                {formatMoney(cart.totalAmount)}
              </Text>
              <Text
                className="mt-1.5 block truncate text-[22rpx] tracking-[0.03em]"
                style={{ color: "rgba(251, 246, 236, 0.64)" }}
              >
                {cart.hasUnavailable
                  ? "有菜品售罄，请到购物车调整"
                  : !orderable
                    ? cartDisabledReason
                    : `同桌共享购物车 · ${cart.itemCount} 件`}
              </Text>
            </View>
            <View
              className="c-cart-float-cta"
              data-disabled={canSubmitCart(cart) && orderable ? "false" : "true"}
            >
              <Text className="text-[28rpx] font-semibold">去购物车</Text>
              <GlyphIcon name="chevron-right" className="text-[24rpx]" />
            </View>
          </View>
        ) : (
          <View className="flex justify-center">
            <Text className="rounded-full border border-[var(--c-border)] bg-[var(--c-bg)] px-4 py-1.5 text-[22rpx] tracking-[0.04em] text-[var(--c-muted)]">
              {orderable ? "选好菜品后，点击「去购物车」提交订单" : cartDisabledReason}
            </Text>
          </View>
        )}
      </View>

      <Sheet open={partyEditOpen} title="修改用餐人数" onClose={() => setPartyEditOpen(false)}>
        <View className="px-5 pb-6 pt-3">
          <Text className="block text-[25rpx] leading-relaxed text-[var(--c-muted)]">
            人数用于门店准备餐具，修改后同桌伙伴会实时看到。
          </Text>
          <View className="mt-4 grid grid-cols-4 gap-2.5">
            {QUICK_PARTY_SIZES.map((size) => {
              const selected = !useCustomParty && partyDraft === size;
              return (
                <View
                  key={size}
                  className={`c-press c-serif flex h-12 items-center justify-center rounded-[20rpx] border text-[32rpx] font-semibold ${
                    selected
                      ? "border-[var(--c-primary)] bg-[var(--c-primary)] text-[var(--c-on-primary)]"
                      : "border-[var(--c-border)] bg-[var(--c-surface)] text-[var(--c-text)]"
                  }`}
                  onClick={() => {
                    setUseCustomParty(false);
                    setPartyDraft(size);
                  }}
                >
                  <Text>{size}人</Text>
                </View>
              );
            })}
            <View
              className={`c-press col-span-4 flex h-10 items-center justify-center rounded-[20rpx] border text-[26rpx] font-medium ${
                useCustomParty
                  ? "border-[var(--c-primary)] bg-[var(--c-primary)] text-[var(--c-on-primary)]"
                  : "border-[var(--c-border)] bg-[var(--c-surface)] text-[var(--c-text)]"
              }`}
              onClick={() => setUseCustomParty(true)}
            >
              <Text>其他人数</Text>
            </View>
          </View>
          {useCustomParty ? (
            <View className="mt-3">
              <View className="flex items-center gap-2">
                <Input
                  type="number"
                  value={partyCustom}
                  onInput={(event) => setPartyCustom(event.detail.value)}
                  placeholder="输入人数"
                  placeholderClass="c-input-placeholder"
                  className={`c-field h-auto min-w-0 flex-1 px-4 py-2.5 text-[32rpx] ${
                    partyCustomInvalid ? "border-[#b54737]" : ""
                  }`}
                />
                <Text className="shrink-0 text-[23rpx] text-[var(--c-muted)]">
                  最多 {TABLE_SESSION_PARTY_SIZE_MAX} 人
                </Text>
              </View>
              <Text
                className={`mt-1.5 block text-[23rpx] ${
                  partyCustomInvalid ? "text-[#8a3328]" : "text-[var(--c-muted)]"
                }`}
              >
                请输入 1–{TABLE_SESSION_PARTY_SIZE_MAX} 的整数
                {partyCustomInvalid ? "（不能为空、超出范围或非整数）" : ""}
              </Text>
            </View>
          ) : null}
          <View className="mt-5 grid grid-cols-2 gap-2.5">
            <View
              className="c-press c-btn-secondary"
              onClick={() => setPartyEditOpen(false)}
            >
              <Text>取消</Text>
            </View>
            <View
              className={`c-press c-btn-primary ${partySaving || effectivePartyDraft === null ? "opacity-45" : ""}`}
              onClick={() => {
                if (!partySaving) void savePartySize();
              }}
            >
              <Text>{partySaving ? "保存中…" : "保存人数"}</Text>
            </View>
          </View>
        </View>
      </Sheet>

      <OptionSheet
        open={!!sheetItem}
        item={sheetItem}
        submitting={sheetSubmitting}
        onClose={() => setSheetItem(null)}
        onAdd={(payload) => void handleSheetAdd(payload)}
      />
    </PageRoot>
  );
}
