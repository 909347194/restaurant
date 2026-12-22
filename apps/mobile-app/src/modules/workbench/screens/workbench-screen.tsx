import { useCallback, useState } from "react";
import { ScrollView, View } from "react-native";
import { router } from "expo-router";
import { ChevronLeft, MapPin } from "lucide-react-native";
import { Pressable } from "react-native";

import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { Screen } from "@/src/core/ui/screen";
import { appRefreshControl } from "@/src/core/ui/refresh-control";
import { useRefreshOnFocus } from "@/src/core/query/use-refresh-on-focus";
import { useSessionStore } from "@/src/core/auth/session.store";
import { reloadProfile } from "@/src/core/auth/session.actions";
import { isHeadquarters, isStoreManagement, roleLabels } from "@/src/core/permissions/access";
import { useStoreName } from "@/src/modules/profile/api";
import { buildWorkbench } from "../entries";
import { EntryTile } from "../components/entry-tile";

function greeting(): string {
  const hour = new Date().getHours();
  if (hour < 6) return "夜班辛苦了";
  if (hour < 11) return "早上好";
  if (hour < 14) return "中午好";
  if (hour < 18) return "下午好";
  return "晚上好";
}

/**
 * 工作台 · 入口聚合页（从门店群聊右上或「我」进入）：
 * 紧凑头部（返回 + 标题 + 门店 pill［仅门店账号］）→ 问候 + 角色 → 身份胶囊 → 入口宫格。
 * 不放无行为的装饰性按钮（铃铛等）；总部账号不显示门店 pill（不绑定单店）。
 *
 * 一个页面服务老板/店长/厨师长/经理/财务/员工/超管全部角色：入口由 entries.ts 的
 * visible 谓词裁剪，页面本身不写任何 if (role === ...)，避免随角色增加而长成沼泽。
 */
export function WorkbenchScreen() {
  const user = useSessionStore((state) => state.user);
  const storeName = useStoreName(user?.storeId ?? null);
  const [refreshing, setRefreshing] = useState(false);
  const headquarters = isHeadquarters(user);
  const sections = buildWorkbench(user);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await reloadProfile();
    setRefreshing(false);
  }, []);

  // 回到工作台静默同步身份与门店信息（不转圈；下拉刷新才显示指示器）
  useRefreshOnFocus(reloadProfile);

  return (
    <Screen>
      <ScrollView
        className="bg-background flex-1"
        contentContainerStyle={{ flexGrow: 1 }}
        showsVerticalScrollIndicator={false}
        refreshControl={appRefreshControl(refreshing, () => void onRefresh())}
      >
        {/* 紧凑头部：返回 + 标题 + 门店；问候与身份压成两行，不再用大块品牌头图占空间 */}
        <View className="px-4 pb-3 pt-2">
          <View className="flex-row items-center gap-2">
            {router.canGoBack() ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="返回"
                hitSlop={10}
                onPress={() => router.back()}
                className="border-border bg-card h-9 w-9 items-center justify-center rounded-full border active:opacity-80"
              >
                <Icon as={ChevronLeft} size={18} className="text-foreground" />
              </Pressable>
            ) : null}
            <Text className="text-foreground flex-1 text-[22px] font-bold tracking-tight">
              工作台
            </Text>
            {headquarters ? null : (
              <View className="border-border bg-card flex-row items-center gap-1 rounded-full border px-2.5 py-1">
                <Icon as={MapPin} size={11} className="text-muted-foreground" />
                <Text
                  className="text-foreground max-w-[120px] text-[12px] font-medium"
                  numberOfLines={1}
                >
                  {storeName}
                </Text>
              </View>
            )}
          </View>

          <View className="mt-3 flex-row items-center gap-2">
            <Text className="text-foreground text-[15px] font-semibold">
              {greeting()}，{user?.name ?? "员工"}
            </Text>
            <Text className="text-muted-foreground text-[12px]">
              {roleLabels(user).join(" · ") || "—"}
            </Text>
          </View>

          <View className="mt-2 flex-row flex-wrap gap-1.5">
            <View className="border-border bg-card rounded-full border px-2.5 py-0.5">
              <Text className="text-muted-foreground text-[11px]">
                工号 {user?.employeeNo ?? "—"}
              </Text>
            </View>
            {isStoreManagement(user) ? (
              <View className="border-border bg-card rounded-full border px-2.5 py-0.5">
                <Text className="text-muted-foreground text-[11px]">门店管理层</Text>
              </View>
            ) : null}
            {isHeadquarters(user) ? (
              <View className="border-border bg-card rounded-full border px-2.5 py-0.5">
                <Text className="text-muted-foreground text-[11px]">总部视角（跨店只读）</Text>
              </View>
            ) : null}
          </View>
        </View>

        {/* 入口宫格 */}
        <View className="flex-1 px-4 pb-32 pt-1">
          {sections.map((section) => (
            <View key={section.group} className="mb-7 last:mb-0">
              <View className="mb-3 flex-row items-center gap-2 px-1">
                <View className="bg-primary h-4 w-1 rounded-full" />
                <Text className="text-foreground text-[15px] font-bold tracking-tight">
                  {section.label}
                </Text>
              </View>
              <View className="flex-row flex-wrap gap-2.5">
                {section.entries.map((entry) => (
                  <EntryTile key={entry.key} entry={entry} />
                ))}
              </View>
            </View>
          ))}
        </View>
      </ScrollView>
    </Screen>
  );
}
