import { useCallback, useEffect, useMemo, useState } from "react";
import { Platform, Pressable, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { runOnJS, useSharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Text } from "@/components/ui/text";
import { useSessionStore } from "@/src/core/auth/session.store";
import { Screen } from "@/src/core/ui/screen";
import { useRefreshOnFocus } from "@/src/core/query/use-refresh-on-focus";
import { cn } from "@/lib/utils";
import { GuestThreadList } from "@/src/modules/guest-chat/components/guest-thread-list";
import { useGuestChatOverview } from "@/src/modules/guest-chat/hooks/use-guest-chat";
import { guestChatThreadUnreadBadge } from "@/src/modules/guest-chat/lib/format";
import { StoreKdsScreen } from "@/src/modules/kds/screens/store-kds-screen";
import { StoreOverviewScreen } from "./store-overview-screen";

type StoreHubTab = "live" | "guest" | "kds";

/** 列顺序：左右滑动与顶部 Tab 共用同一顺序（向左滑 = 下一列，向右滑 = 上一列） */
const TAB_ORDER: StoreHubTab[] = ["live", "guest", "kds"];
/** 横向滑动换列的唯一口径：阈值与左边缘保留区（26pt 与 EdgeSwipeBack 触发区一致） */
const SWIPE_DISTANCE = 48;
const SWIPE_EDGE = 26;

/** 按 userId + storeId 隔离记住上次选择列；切换账号/门店或退出登录不会串列 */
const rememberedTabs = new Map<string, StoreHubTab>();

function rememberedTabKey(
  userId: string | null | undefined,
  storeId: string | null | undefined,
): string | null {
  if (!userId || !storeId) return null;
  return `${userId}:${storeId}`;
}

function HubTab({
  active,
  label,
  badge,
  onPress,
  accessibilityLabel,
}: {
  active: boolean;
  label: string;
  badge?: string | null;
  onPress: () => void;
  accessibilityLabel: string;
}) {
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityState={{ selected: active }}
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      className="relative flex-1 items-center justify-center py-3 active:opacity-75"
    >
      <View className="flex-row items-center gap-1.5">
        <Text
          className={cn(
            "text-[15px]",
            active ? "text-primary font-semibold" : "text-muted-foreground font-medium",
          )}
        >
          {label}
        </Text>
        {badge ? (
          <View
            accessibilityLabel={`${badge} 条顾客未读`}
            className="bg-destructive h-[18px] min-w-[18px] items-center justify-center rounded-full px-1"
          >
            <Text className="text-[10px] font-bold leading-4 text-white">{badge}</Text>
          </View>
        ) : null}
      </View>
      {active ? (
        <View className="bg-primary absolute bottom-0 h-[2.5px] w-7 rounded-full" />
      ) : null}
    </Pressable>
  );
}

/**
 * 门店页（底部「门店」Tab，门店员工/店长视角）。
 *
 * - 顶部等宽三列 Tab：「现场」（经营/桌态大盘）、「顾客」（本店顾客桌台接待）、「后厨」（本店 KDS 待上工单只读看板）；
 * - 顶部 Tab 背景透明，内容区支持左右滑动切换相邻列；左边缘 26pt 留给系统/全局侧滑返回，不抢返回手势；
 * - 「首页」仍是同事群，顾客入口不放在首页；
 * - 「顾客」列带接待中未读总数角标；切换列不清未读，进入单桌对话页才标该桌已读；
 * - 「后厨」与本店后厨大屏同一套数据/分组口径，实时同步；只读，上菜仍在「现场」桌台详情操作；
 * - 上次选择列按 userId + storeId 隔离记忆，退出登录清空；
 * - 「后厨」WebView 进入门店页后延迟预热并保持挂载：切走再切回不重建、不重新换票；仅首次加载付出等待；
 * - App 底部 Tab 是绝对定位的悬浮胶囊，后厨 WebView 需按胶囊高度预留底部安全区，否则长菜单与底栏重合、底部备注会被遮住；
 * - 底部「门店」Tab 未读角标由 tabs 布局复用同一份 overview 缓存展示。
 */
export function StoreHubScreen() {
  const insets = useSafeAreaInsets();
  const userId = useSessionStore((state) => state.user?.id ?? null);
  const storeId = useSessionStore((state) => state.user?.storeId ?? null);
  const status = useSessionStore((state) => state.status);
  const tabKey = rememberedTabKey(userId, storeId);
  const [tab, setTab] = useState<StoreHubTab>(
    () => (tabKey ? rememberedTabs.get(tabKey) : undefined) ?? "live",
  );
  /** 后厨 WebView 一旦预热/进入过就保持挂载，切列只切显隐，不重建、不重新换票 */
  const [kdsWarm, setKdsWarm] = useState(tab === "kds");
  /**
   * Android WebView 在隐藏（opacity: 0）预热后切回可见时会出现整块黑屏（iOS 正常），
   * 因此 Android 仅在「后厨」列激活时挂载、离开即卸载；iOS 继续保留隐藏预热与常驻。
   */
  const kdsPersistent = Platform.OS !== "android";
  const kdsMounted = tab === "kds" || (kdsPersistent && kdsWarm);
  const overviewQuery = useGuestChatOverview();
  const totalUnread = overviewQuery.data?.totalUnread ?? 0;
  const badge = guestChatThreadUnreadBadge(totalUnread);
  /** 与 FloatingTabBar 同口径：64pt 胶囊 + 底部安全区（至少 10pt），给 WebView 让出完整可视高度 */
  const kdsBottomReserve = 64 + Math.max(insets.bottom, 10);

  // 切换账号/门店时恢复各自记住的列
  useEffect(() => {
    const next = tabKey ? rememberedTabs.get(tabKey) : undefined;
    setTab(next ?? "live");
  }, [tabKey]);

  // 退出登录时清空所有账号的记住列
  useEffect(() => {
    if (status === "unauthenticated") rememberedTabs.clear();
  }, [status]);

  // 后厨 WebView 预热：进入门店页后先让现场渲染，再后台挂载后厨入口（带 120 秒一次性票）；
  // 用户点「后厨」时多半已加载完成，实现秒开；之后切列只切显隐，WebView 保持存活。
  // Android 不做隐藏预热（隐藏 WebView 切回可见会黑屏），只在进入后厨列时创建。
  useEffect(() => {
    if (!kdsPersistent) return undefined;
    if (tab === "kds") {
      setKdsWarm(true);
      return undefined;
    }
    if (kdsWarm) return undefined;
    const timer = setTimeout(() => setKdsWarm(true), 600);
    return () => clearTimeout(timer);
  }, [tab, kdsWarm, kdsPersistent]);

  // 回到门店页（切回 Tab / 从桌台详情或对话页返回）静默同步 overview
  const refetchOverview = overviewQuery.refetch;
  useRefreshOnFocus(refetchOverview);

  const switchTab = useCallback(
    (next: StoreHubTab) => {
      if (tabKey) rememberedTabs.set(tabKey, next);
      setTab(next);
      if (next === "guest" && overviewQuery.isStale) {
        void overviewQuery.refetch();
      }
    },
    [overviewQuery, tabKey],
  );

  const stepTab = useCallback(
    (direction: 1 | -1) => {
      const next = TAB_ORDER[TAB_ORDER.indexOf(tab) + direction];
      if (next) switchTab(next);
    },
    [switchTab, tab],
  );

  // 现场 / 顾客列：内容区横向滑动切列。KDS 是 WebView，改由注入脚本识别横滑后桥接回来，
  // 避免宿主手势抢走后厨顶部桌台队列的横向滚动。
  const swipeStartX = useSharedValue(0);
  const swipeStartY = useSharedValue(0);
  const swipeTracking = useSharedValue(false);
  const swipeGesture = useMemo(
    () =>
      Gesture.Pan()
        .manualActivation(true)
        .onTouchesDown((event) => {
          "worklet";
          const touch = event.changedTouches[0];
          if (!touch) {
            swipeTracking.value = false;
            return;
          }
          swipeStartX.value = touch.x;
          swipeStartY.value = touch.y;
          swipeTracking.value = true;
        })
        .onTouchesMove((event, manager) => {
          "worklet";
          if (!swipeTracking.value) return;
          const touch = event.changedTouches[0];
          if (!touch) return;
          const dx = touch.x - swipeStartX.value;
          const dy = touch.y - swipeStartY.value;
          // 左边缘向右滑交给 EdgeSwipeBack / iOS 原生侧滑返回，不在这里切列
          if (swipeStartX.value <= SWIPE_EDGE && dx > 0) {
            swipeTracking.value = false;
            manager.fail();
            return;
          }
          const absX = Math.abs(dx);
          const absY = Math.abs(dy);
          if (absX > 14 && absX > absY * 1.5) {
            swipeTracking.value = false;
            manager.activate();
          } else if (absY > 12 && absY >= absX) {
            // 纵向滚动优先：让页面自己的 ScrollView / FlatList 处理
            swipeTracking.value = false;
            manager.fail();
          }
        })
        .onEnd((event) => {
          "worklet";
          if (event.translationX <= -SWIPE_DISTANCE) runOnJS(stepTab)(1);
          else if (event.translationX >= SWIPE_DISTANCE) runOnJS(stepTab)(-1);
        })
        .onFinalize(() => {
          "worklet";
          swipeTracking.value = false;
        }),
    [stepTab, swipeStartX, swipeStartY, swipeTracking],
  );

  const handleKdsSwipe = useCallback(
    (direction: "prev" | "next") => stepTab(direction === "next" ? 1 : -1),
    [stepTab],
  );

  return (
    <Screen edges={["top", "left", "right"]} className="bg-background">
      <View className="flex-row">
        <HubTab
          active={tab === "live"}
          label="现场"
          onPress={() => switchTab("live")}
          accessibilityLabel="现场，门店经营与桌态"
        />
        <HubTab
          active={tab === "guest"}
          label="顾客"
          badge={badge}
          onPress={() => switchTab("guest")}
          accessibilityLabel={
            totalUnread > 0 ? `顾客接待，${totalUnread} 条未读` : "顾客接待"
          }
        />
        <HubTab
          active={tab === "kds"}
          label="后厨"
          onPress={() => switchTab("kds")}
          accessibilityLabel="后厨，本店待上工单看板"
        />
      </View>

      <View className="flex-1">
        {tab === "live" ? (
          <GestureDetector gesture={swipeGesture}>
            <View className="flex-1" collapsable={false}>
              <StoreOverviewScreen embedded hideHeader edges={[]} />
            </View>
          </GestureDetector>
        ) : null}
        {tab === "guest" ? (
          <GestureDetector gesture={swipeGesture}>
            <View className="flex-1" collapsable={false}>
              <GuestThreadList embedded />
            </View>
          </GestureDetector>
        ) : null}
        {kdsMounted ? (
          <View
            style={
              tab === "kds"
                ? { flex: 1, paddingBottom: kdsBottomReserve, backgroundColor: "#09090b" }
                : {
                    position: "absolute",
                    top: 0,
                    right: 0,
                    bottom: kdsBottomReserve,
                    left: 0,
                    opacity: 0,
                  }
            }
            pointerEvents={tab === "kds" ? "auto" : "none"}
            accessibilityElementsHidden={tab !== "kds"}
            importantForAccessibility={tab === "kds" ? "auto" : "no-hide-descendants"}
          >
            <StoreKdsScreen storeId={storeId} active={tab === "kds"} onSwipe={handleKdsSwipe} />
          </View>
        ) : null}
      </View>
    </Screen>
  );
}