import { useCallback, useRef, useState } from "react";
import { Alert, BackHandler, Pressable, ScrollView, View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import {
  ChevronLeft,
  ChevronRight,
  Package,
  ScanLine,
  ShieldCheck,
  UtensilsCrossed,
} from "lucide-react-native";
import type { TableSessionEntryTicket } from "@restaurant/shared";

import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { useSessionStore } from "@/src/core/auth/session.store";
import { env } from "@/src/core/config/env";
import { useHideTabBar } from "@/src/core/navigation/tab-bar-visibility";
import { Screen } from "@/src/core/ui/screen";
import { posApi, posKeys } from "@/src/modules/pos/api";
import { readableError } from "@/src/modules/pos/lib/format";
import { useStoreName } from "@/src/modules/profile/api";
import { DineInSheet } from "../components/dine-in-sheet";
import { OrderingWebView, type OrderingWebViewHandle } from "../components/ordering-webview";
import { QrScanner } from "../components/qr-scanner";
import { buildStaffEntryUrl, resolveOrderingUrl } from "../lib/scan-payload";
import {
  consumeOrderingTableIntent,
  peekOrderingTableIntent,
} from "../lib/table-intent";
import { TakeoutScreen } from "./takeout-screen";

type OrderingStage =
  | { kind: "idle" }
  | { kind: "scanning" }
  | { kind: "dineIn"; initialTableId?: string | null }
  | { kind: "takeout" }
  | { kind: "ordering"; url: string; context: OrderingContext };

/** 进入点单的方式：只用于原生顶栏/返回口径，不影响 H5 内部（都是同一套顾客界面） */
type OrderingContext =
  | { mode: "selfScan" }
  | {
      mode: "staffDineIn";
      tableName: string;
      /** 本桌已在用餐中（OPEN）→ 这次进入是加菜，不是首次点单 */
      addOn: boolean;
      /** 重试时 App 凭它重新换票（一次票只能用一次） */
      sessionId: string;
    };

/** 点单 Tab 首屏的两个入口：堂食（选桌进顾客同一界面）/ 打包外带（无桌会话） */
type EntryKey = "dineIn" | "takeout";

const ENTRY_CARDS: readonly {
  key: EntryKey;
  title: string;
  description: string;
  icon: typeof UtensilsCrossed;
}[] = [
  {
    key: "dineIn",
    title: "堂食点单",
    description: "店内用餐 · 选桌后进入顾客同一套点单界面",
    icon: UtensilsCrossed,
  },
  {
    key: "takeout",
    title: "打包外带",
    description: "打包带走 · 无需选桌，下单后直接进后厨",
    icon: Package,
  },
];

/**
 * 点单子流程的紧凑单行顶栏（选桌 / 打包外带 / WebView 点单页共用）：
 * 替代原来「22px 大标题 + 13px 副标题 + 两个文字按钮」的两行 ScreenHeader——
 * 一行放下 [返回圆钮] 标题 · 副标题(小字同行) [扫码圆钮]，把高度让给 WebView 里的顾客点单界面。
 */
function OrderingTopBar({
  title,
  meta,
  onBack,
  onScan,
  scanLabel = "扫码",
}: {
  title: string;
  meta?: string;
  onBack: () => void;
  onScan?: () => void;
  scanLabel?: string;
}) {
  return (
    <View className="flex-row items-center gap-2 px-4 pb-1.5 pt-1">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="返回"
        hitSlop={10}
        onPress={onBack}
        className="border-border bg-card active:bg-accent h-9 w-9 items-center justify-center rounded-full border"
      >
        <Icon as={ChevronLeft} size={19} className="text-foreground" />
      </Pressable>
      <View className="min-w-0 flex-1 flex-row items-baseline gap-1.5">
        <Text
          className="text-foreground shrink text-[17px] font-bold tracking-tight"
          numberOfLines={1}
        >
          {title}
        </Text>
        {meta ? (
          <Text className="text-muted-foreground flex-1 text-[12px]" numberOfLines={1}>
            {meta}
          </Text>
        ) : null}
      </View>
      {onScan ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={scanLabel}
          hitSlop={10}
          onPress={onScan}
          className="border-border bg-card active:bg-accent h-9 w-9 items-center justify-center rounded-full border"
        >
          <Icon as={ScanLine} size={17} className="text-foreground" />
        </Pressable>
      ) : null}
    </View>
  );
}

/**
 * 点单 Tab：员工代客点单入口（所属门店默认就是当前员工所在门店）。
 *
 * 版式（用户 2026-12-21 定稿）：顶部一行「店名 + 右上角扫码圆钮」（不再放大标题/头图），
 * 正文两张主卡片「堂食点单 / 打包外带」——一眼两选。
 *
 * 业务时机（用户 2026-12-21 明确）：顾客能自己点就自己点（小程序 / H5 自助）；
 * **只有顾客让服务员代点时才用 App 点单**。所以堂食入口是「选一张桌」而不是扫码——
 * 服务员面对的是一张具体的桌，而不是顾客手里的二维码。
 *
 * 两条链路的实现口径（2026-12-21）：
 * - 堂食：员工令牌 → `POST /table-sessions/:id/entry-ticket` 换一次性 ticket（120 秒）
 *   → WebView 打开 H5 `/entry?ticket=…` → H5 换成顾客凭证后进同一套菜单/购物车/下单界面。
 *   员工令牌（可收银、可退菜）永远不进 WebView，WebView 里只有 4 小时的顾客级凭证。
 * - 打包外带：App 原生极简快单（`TakeoutScreen`）——外带没有桌会话，顾客通道的凭证/购物车/下单
 *   全绑在会话上；直接复用员工已有的 `POST /orders`（dineType=TAKEOUT）最快，零后端改动。
 *   只做固定价菜品（含规格/口味），称重菜去收银台。
 *
 * App → WebView 的进入/退出口径（2026-12-22 收敛）：
 * - 每次进入用 `key={url}` 重建 WebView：换票换桌后加载状态机（打点/遮罩/错误页/历史）不残留；
 * - 返回（顶栏 ← / Android 硬件返回）先退 WebView 历史，退无可退才退出：代客点单回「选桌」并
 *   刷新桌态（刚开台 / 刚下过单），自助扫码视角回点单首屏；
 * - 代客点单的 WebView 顶栏不给「重新扫码」——选桌换票已经确定了这桌，不该把员工切去顾客扫码视角；
 * - 一次性换票地址加载失败后「重试」：还停在入口页时由 App 重新换一张票再打开，不重放旧票；
 * - H5 自己跳出本桌会话（清台/会话结束、凭证过期被路由守卫踢回 /scan、点了「重新扫码」等首页入口）
 *   → App 接管退出 WebView 回选桌页重新换票：WebView 里没有相机，顾客扫码首页在 App 里是死路。
 */
export function OrderingScreen({ embedded = false }: { embedded?: boolean } = {}) {
  const user = useSessionStore((state) => state.user);
  const storeId = user?.storeId ?? null;
  const storeName = useStoreName(storeId);
  const queryClient = useQueryClient();
  const webViewRef = useRef<OrderingWebViewHandle>(null);

  // 从门店空闲桌详情「去点单」：读取一次性预选意图直进选桌并预选该桌；
  // 首次挂载用 peek 避免先闪一下点单首屏，真正清空交给下面获得焦点时的 consume。
  const [stage, setStage] = useState<OrderingStage>(() => {
    const tableId = peekOrderingTableIntent();
    return tableId ? { kind: "dineIn", initialTableId: tableId } : { kind: "idle" };
  });
  const [scanError, setScanError] = useState<string | null>(null);
  /** 从门店桌台「去点单」进来：退出选桌/点单时直接返回门店现场，不再停在点单首屏 */
  const fromStoreTableRef = useRef(false);

  // 堂食点单不能提前换票（票绑定具体桌会话），但桌台/会话列表可以先拉好：
  // 进入「点单」Tab 即并行预取，点「堂食点单」时选桌页直接出桌，不再等一次接口。
  useFocusEffect(
    useCallback(() => {
      if (!storeId) return;
      void queryClient.prefetchQuery({
        queryKey: posKeys.tables(storeId),
        queryFn: () => posApi.tables(storeId),
        staleTime: 30_000,
      });
      void queryClient.prefetchQuery({
        queryKey: posKeys.sessions(storeId),
        queryFn: () => posApi.sessions({ storeId }),
        staleTime: 10_000,
      });
    }, [queryClient, storeId]),
  );

  useFocusEffect(
    useCallback(() => {
      const tableId = consumeOrderingTableIntent();
      if (tableId) {
        fromStoreTableRef.current = true;
        setStage({ kind: "dineIn", initialTableId: tableId });
      }
    }, []),
  );

  // 子流程（选桌 / 外带快单 / 扫码 / 顾客点单）都是整屏界面：Tab 页里隐藏悬浮底栏，
  // 否则选桌弹层底部的动作行会落进底栏背后、紧贴屏幕底部。
  // 栈路由 `/ordering`（工作台入口）本身没有底栏，不需要也不该去动底栏状态。
  useHideTabBar(embedded && stage.kind !== "idle");

  /** 退出堂食选桌：门店桌台直达的返回门店现场；从点单首屏正常进入的回点单首屏 */
  const closeDineIn = useCallback(() => {
    const goBack = fromStoreTableRef.current && router.canGoBack();
    fromStoreTableRef.current = false;
    setStage({ kind: "idle" });
    if (goBack) router.back();
  }, []);

  /** 顶栏返回：Tab 页回点单首屏；栈页（工作台进入）回上一页，退无可退回首页 */
  const backToEntry = useCallback(() => {
    if (embedded) {
      setStage({ kind: "idle" });
      return;
    }
    if (router.canGoBack()) router.back();
    else router.replace("/");
  }, [embedded]);

  /**
   * 退出 WebView：
   * - 代客点单：回「选桌」而不是回点单首屏（服务员多半还要接着点下一桌），并让桌态失效重拉
   *   ——刚开台 / 刚下过单，桌卡状态可能已经变了（设计文档 §3.4-7）；
   * - 自助扫码视角（顾客自己拿手机扫的桌码，员工代扫）：回点单首屏（栈入口交给路由返回）。
   */
  const leaveOrdering = useCallback(() => {
    if (stage.kind === "ordering" && stage.context.mode === "staffDineIn") {
      if (storeId) {
        void queryClient.invalidateQueries({ queryKey: posKeys.tables(storeId) });
        void queryClient.invalidateQueries({ queryKey: posKeys.sessions(storeId) });
      }
      setStage({ kind: "dineIn" });
      return;
    }
    backToEntry();
  }, [backToEntry, queryClient, stage, storeId]);

  /** WebView 顶栏返回 / 硬件返回：先退 WebView 页面历史，退无可退再退出整个点单子流程 */
  const handleOrderingBack = useCallback(() => {
    if (webViewRef.current?.goBack()) return;
    leaveOrdering();
  }, [leaveOrdering]);

  const openScanner = useCallback(() => {
    setScanError(null);
    setStage({ kind: "scanning" });
  }, []);

  const closeScanner = useCallback(() => {
    setScanError(null);
    setStage({ kind: "idle" });
  }, []);

  // Android 硬件返回（唯一入口，WebView 不再单独注册 BackHandler——子组件先注册、父组件后注册，
  // RN 会先调后注册的父级 handler，造成「WebView 有历史却被直接关掉」）
  useFocusEffect(
    useCallback(() => {
      if (stage.kind === "idle") return undefined;
      const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
        switch (stage.kind) {
          case "scanning":
            closeScanner();
            return true;
          case "dineIn":
            closeDineIn();
            return true;
          case "takeout":
            setStage({ kind: "idle" });
            return true;
          case "ordering":
            if (webViewRef.current?.goBack()) return true;
            leaveOrdering();
            return true;
          default:
            return false;
        }
      });
      return () => subscription.remove();
    }, [closeDineIn, closeScanner, leaveOrdering, stage.kind]),
  );

  const handleScanned = useCallback((raw: string) => {
    const result = resolveOrderingUrl(raw, env.consumerAppUrl);
    if (!result.ok) {
      // 不合法（格式不对 / 非同源）：留在取景页并显示原因，可继续扫下一张
      setScanError(result.reason);
      return;
    }
    setScanError(null);
    setStage({ kind: "ordering", url: result.url, context: { mode: "selfScan" } });
  }, []);

  /** 换票到手：拼 H5 地址 → 同源校验 → 打开 WebView（entryPath 由后端给，App 不解析 H5 路由） */
  const handleEntryTicket = useCallback((ticket: TableSessionEntryTicket, addOn: boolean) => {
    const target = buildStaffEntryUrl(env.consumerAppUrl, ticket.entryPath);
    if (!target.ok) {
      // 配置/下发异常：留在选桌页并说明原因，不把服务员甩回点单首屏
      Alert.alert("打不开点单页", target.reason);
      return;
    }
    setScanError(null);
    setStage({
      kind: "ordering",
      url: target.url,
      context: {
        mode: "staffDineIn",
        tableName: ticket.tableName,
        addOn,
        sessionId: ticket.sessionId,
      },
    });
  }, []);

  /** WebView 重试入口页加载时：旧票可能已兑换/过期，凭 sessionId 重新换一张新票（新 URL → 重建 WebView） */
  const renewStaffEntry = useCallback(async () => {
    if (stage.kind !== "ordering" || stage.context.mode !== "staffDineIn") {
      return { ok: false as const, message: "换票失败，请返回重试。" };
    }
    const context = stage.context;
    try {
      const ticket = await posApi.entryTicket(context.sessionId);
      const target = buildStaffEntryUrl(env.consumerAppUrl, ticket.entryPath);
      if (!target.ok) return { ok: false as const, message: target.reason };
      setStage({ kind: "ordering", url: target.url, context });
      return { ok: true as const };
    } catch (err) {
      return { ok: false as const, message: readableError(err, "换票失败，请重试。") };
    }
  }, [stage]);

  if (stage.kind === "scanning") {
    return <QrScanner errorMessage={scanError} onScanned={handleScanned} onCancel={closeScanner} />;
  }

  if (stage.kind === "dineIn" || stage.kind === "takeout") {
    const isDineIn = stage.kind === "dineIn";
    const presetTableIdForStage = stage.kind === "dineIn" ? (stage.initialTableId ?? null) : null;
    const title = isDineIn ? "堂食点单" : "打包外带";
    if (!storeId) {
      // 没有所属门店的员工（如总部账号）用不了代客点单：明确说清楚，不藏入口也不假装能用
      return (
        <Screen>
          <OrderingTopBar title={title} meta="需要所属门店" onBack={backToEntry} />
          <View className="px-5 pt-6">
            <Text variant="muted" className="text-sm leading-6">
              你的账号没有绑定门店，无法代客点单。请让店长在「员工」里为你指定门店。
            </Text>
          </View>
        </Screen>
      );
    }
    return (
      <Screen>
        <OrderingTopBar
          title={title}
          meta={isDineIn ? "选桌 · 服务员代客点单" : "快速开打包单 · 直接下后厨"}
          onBack={isDineIn ? closeDineIn : () => setStage({ kind: "idle" })}
          onScan={isDineIn ? openScanner : undefined}
          scanLabel="扫码"
        />
        <View className="flex-1">
          {isDineIn ? (
            <DineInSheet
              storeId={storeId}
              initialTableId={presetTableIdForStage}
              onClose={closeDineIn}
              onTicket={handleEntryTicket}
            />
          ) : (
            <TakeoutScreen storeId={storeId} />
          )}
        </View>
      </Screen>
    );
  }

  if (stage.kind === "ordering") {
    const staffContext = stage.context.mode === "staffDineIn" ? stage.context : null;
    return (
      <Screen>
        {/* 单行顶栏：Tab 页里底栏在子流程中被隐藏，这里必须留一个明确的「返回」出口。
            代客点单不给「重新扫码」：选桌换票已确定这桌，不该把员工切去顾客扫码视角 */}
        <OrderingTopBar
          title={
            staffContext
              ? `${staffContext.tableName} · ${staffContext.addOn ? "加菜" : "代客点单"}`
              : "顾客点单"
          }
          onBack={handleOrderingBack}
          onScan={staffContext ? undefined : openScanner}
          scanLabel="重新扫码"
        />
        {/* key=url：每次换票（新票/换桌）都重建 WebView 的加载状态机，不残留上一张票的打点/错误态 */}
        <OrderingWebView
          key={stage.url}
          ref={webViewRef}
          url={stage.url}
          onRenewEntry={staffContext ? renewStaffEntry : undefined}
          secondaryLabel={staffContext ? "返回选桌" : "重新扫码"}
          onSecondary={staffContext ? leaveOrdering : openScanner}
          onLeaveSession={staffContext ? leaveOrdering : undefined}
        />
      </Screen>
    );
  }

  return (
    <Screen edges={["top", "left", "right"]} className="bg-background">
      <ScrollView
        className="flex-1 bg-background"
        contentContainerStyle={{ paddingBottom: embedded ? 112 : 32 }}
        showsVerticalScrollIndicator={false}
      >
        {/* 顶部一行：店名 + 小字说明同行 + 右上角扫码（页面名底栏已有，不重复占行） */}
        <View className="flex-row items-center justify-between gap-3 px-5 pb-2.5 pt-1.5">
          <View className="min-w-0 flex-1 flex-row items-baseline gap-2">
            <Text
              className="text-foreground shrink text-[22px] font-bold tracking-tight"
              numberOfLines={1}
            >
              {storeName}
            </Text>
            <Text className="text-muted-foreground flex-1 text-[12px]" numberOfLines={1}>
              代客点单 · 与顾客点单同一界面
            </Text>
          </View>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="扫码点单"
            onPress={openScanner}
            className="border-border bg-card active:opacity-80 h-10 w-10 items-center justify-center rounded-full border"
          >
            <Icon as={ScanLine} size={18} className="text-foreground" />
          </Pressable>
        </View>

        <View className="flex-1 px-4 pt-1">
          {/* 两张主卡片：堂食点单 / 打包外带 */}
          <View className="gap-3">
            {ENTRY_CARDS.map((card) => (
              <Pressable
                key={card.key}
                accessibilityRole="button"
                accessibilityLabel={card.title}
                onPress={() => {
                  setScanError(null);
                  fromStoreTableRef.current = false;
                  setStage({ kind: card.key === "dineIn" ? "dineIn" : "takeout" });
                }}
                className="bg-card active:opacity-85 border-border/70 flex-row items-center gap-3.5 rounded-3xl border p-4"
              >
                <View className="bg-primary/10 h-12 w-12 items-center justify-center rounded-2xl">
                  <Icon as={card.icon} size={22} className="text-primary" />
                </View>
                <View className="flex-1">
                  <Text className="text-foreground text-[16px] font-bold">{card.title}</Text>
                  <Text className="text-muted-foreground mt-0.5 text-[12px] leading-4">
                    {card.description}
                  </Text>
                </View>
                <Icon as={ChevronRight} size={18} className="text-muted-foreground" />
              </Pressable>
            ))}
          </View>

          {/* 两套入口的边界说明（如实写清各自的适用范围） */}
          <View className="mt-4 flex-row items-start gap-2 px-1">
            <Icon as={ShieldCheck} size={14} className="text-muted-foreground mt-0.5" />
            <Text variant="muted" className="flex-1 text-xs leading-5">
              堂食点单：选桌换票后进顾客同一套点单界面（菜单/购物车/下单只有这一套）。打包外带：App
              内极简快单，直接走员工下单接口（固定价菜品 +
              规格口味；称重菜请在收银台开单）。右上角「扫码」仍可直接扫桌台二维码进入顾客视角。
            </Text>
          </View>

          {env.isDev ? (
            <Text variant="muted" className="mt-3 px-1 text-[11px]">
              开发环境点单页地址：{env.consumerAppUrl}
            </Text>
          ) : null}
        </View>
      </ScrollView>
    </Screen>
  );
}
