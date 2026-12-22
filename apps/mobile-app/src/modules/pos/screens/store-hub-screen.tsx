import { useCallback, useState } from "react";
import { Pressable, View } from "react-native";

import { Text } from "@/components/ui/text";
import { useSessionStore } from "@/src/core/auth/session.store";
import { Screen } from "@/src/core/ui/screen";
import { useRefreshOnFocus } from "@/src/core/query/use-refresh-on-focus";
import { cn } from "@/lib/utils";
import { GuestThreadList } from "@/src/modules/guest-chat/components/guest-thread-list";
import { useGuestChatOverview } from "@/src/modules/guest-chat/hooks/use-guest-chat";
import { guestChatThreadUnreadBadge } from "@/src/modules/guest-chat/lib/format";
import { useStoreName } from "@/src/modules/profile/api";
import { StoreOverviewScreen } from "./store-overview-screen";

type StoreHubTab = "live" | "guest";

/** 本次 App 进程内记住上次选择列；首次默认「现场」（保持原门店页落点不变） */
let rememberedTab: StoreHubTab = "live";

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
 * 按产品纠正后的信息架构：
 * - 门店页顶部为等宽两列 Tab：「现场」（已有经营/桌态大盘）与「顾客」（本店顾客桌台接待）；
 * - 「首页」仍是同事群，顾客入口不放在首页；
 * - 「顾客」列带总未读角标；切换列不清未读，只有进入单桌对话页才标该桌已读；
 * - 底部「门店」Tab 的未读角标由 tabs 布局复用同一份 overview 缓存展示。
 */
export function StoreHubScreen() {
  const [tab, setTab] = useState<StoreHubTab>(rememberedTab);
  const storeId = useSessionStore((state) => state.user?.storeId ?? null);
  const storeName = useStoreName(storeId);
  const overviewQuery = useGuestChatOverview();
  const totalUnread = overviewQuery.data?.totalUnread ?? 0;
  const badge = guestChatThreadUnreadBadge(totalUnread);

  // 回到门店页（切回 Tab / 从桌台详情或对话页返回）静默同步 overview
  const refetchOverview = overviewQuery.refetch;
  useRefreshOnFocus(refetchOverview);

  const switchTab = useCallback(
    (next: StoreHubTab) => {
      rememberedTab = next;
      setTab(next);
      if (next === "guest" && overviewQuery.isStale) {
        void overviewQuery.refetch();
      }
    },
    [overviewQuery],
  );

  return (
    <Screen edges={["top", "left", "right"]} className="bg-background">
      <View className="bg-card px-5 pb-1 pt-3">
        <Text className="text-foreground text-[22px] font-bold tracking-tight" numberOfLines={1}>
          {storeName}
        </Text>
        <Text className="text-muted-foreground mt-1 text-[12px]">
          {tab === "live" ? "本店现场 · 桌态与当前菜单" : "顾客接待 · 仅本店在职员工可见"}
        </Text>
      </View>

      <View className="bg-card border-border/70 flex-row border-b">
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
      </View>

      <View className="flex-1">
        {tab === "live" ? (
          <StoreOverviewScreen embedded hideHeader edges={[]} />
        ) : (
          <GuestThreadList embedded />
        )}
      </View>
    </Screen>
  );
}