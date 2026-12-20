import { useCallback, useState } from "react";
import { RefreshControl, ScrollView, View } from "react-native";
import { router } from "expo-router";
import { Bell, ChevronLeft, MapPin, UtensilsCrossed } from "lucide-react-native";
import { Pressable } from "react-native";

import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { Screen } from "@/src/core/ui/screen";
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
 * 工作台 · 视觉参考霸王茶姬 / 星巴克首页（入口聚合页，从「首页」右上或「我」进入）：
 * 顶上是整块深绿品牌头图区（品牌标 + 门店 + 问候语 + 身份胶囊），
 * 下面是叠在头图上的米白圆角内容页（"Sheet"），入口宫格落在内容页里。
 *
 * 一个页面服务老板/店长/厨师长/经理/财务/员工/超管全部角色：入口由 entries.ts 的
 * visible 谓词裁剪，页面本身不写任何 if (role === ...)，避免随角色增加而长成沼泽。
 */
export function WorkbenchScreen() {
  const user = useSessionStore((state) => state.user);
  const storeName = useStoreName(user?.storeId ?? null);
  const [refreshing, setRefreshing] = useState(false);
  const sections = buildWorkbench(user);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await reloadProfile();
    setRefreshing(false);
  }, []);

  return (
    <Screen>
      <ScrollView
        className="bg-primary flex-1"
        contentContainerStyle={{ flexGrow: 1 }}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void onRefresh()}
            tintColor="#FFFFFF"
          />
        }
      >
        {/* 品牌头图区 */}
        <View className="bg-primary px-5 pb-12 pt-3">
          <View className="flex-row items-center justify-between">
            <View className="flex-row items-center gap-2.5">
              {router.canGoBack() ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="返回"
                  hitSlop={10}
                  onPress={() => router.back()}
                  className="bg-primary-foreground/15 h-9 w-9 items-center justify-center rounded-full active:opacity-80"
                >
                  <Icon as={ChevronLeft} size={18} className="text-primary-foreground" />
                </Pressable>
              ) : null}
              <View className="bg-primary-foreground/15 h-10 w-10 items-center justify-center rounded-2xl">
                <Icon as={UtensilsCrossed} size={18} className="text-primary-foreground" />
              </View>
              <View>
                <Text className="text-primary-foreground/60 text-[11px] font-medium tracking-[2px]">
                  门店宝
                </Text>
                <View className="mt-0.5 flex-row items-center gap-1">
                  <Icon as={MapPin} size={12} className="text-primary-foreground/80" />
                  <Text className="text-primary-foreground text-[13px] font-semibold">
                    {storeName}
                  </Text>
                </View>
              </View>
            </View>
            <View className="bg-primary-foreground/10 h-10 w-10 items-center justify-center rounded-full">
              <Icon as={Bell} size={18} className="text-primary-foreground" />
            </View>
          </View>

          <Text className="text-primary-foreground mt-6 text-[28px] font-bold leading-9 tracking-tight">
            {greeting()}，{user?.name ?? "员工"}
          </Text>
          <Text className="text-primary-foreground/70 mt-1 text-[13px]">
            {roleLabels(user).join(" · ") || "—"}
          </Text>

          <View className="mt-4 flex-row flex-wrap gap-2">
            <View className="bg-primary-foreground/10 rounded-full px-3 py-1">
              <Text className="text-primary-foreground/85 text-[11px] font-medium">
                工号 {user?.employeeNo ?? "—"}
              </Text>
            </View>
            {isStoreManagement(user) ? (
              <View className="bg-primary-foreground/10 rounded-full px-3 py-1">
                <Text className="text-primary-foreground/85 text-[11px] font-medium">
                  门店管理层
                </Text>
              </View>
            ) : null}
            {isHeadquarters(user) ? (
              <View className="bg-primary-foreground/10 rounded-full px-3 py-1">
                <Text className="text-primary-foreground/85 text-[11px] font-medium">
                  总部视角（跨店只读）
                </Text>
              </View>
            ) : null}
          </View>
        </View>

        {/* 叠在头图上的米白内容页 */}
        <View className="bg-background -mt-6 flex-1 rounded-t-[28px] px-4 pb-32 pt-6">
          {sections.map((section) => (
            <View key={section.group} className="mb-7 last:mb-0">
              <View className="mb-3 flex-row items-center gap-2 px-1">
                <View className="bg-primary h-4 w-1 rounded-full" />
                <Text className="text-foreground text-[15px] font-bold tracking-tight">
                  {section.label}
                </Text>
              </View>
              <View className="flex-row flex-wrap justify-between gap-y-3">
                {section.entries.map((entry) => (
                  <EntryTile key={entry.key} entry={entry} />
                ))}
              </View>
            </View>
          ))}

          <Text className="text-muted-foreground mt-7 text-center text-[11px] leading-5">
            带「待接入」角标的功能，后端接口尚未落地，页面会明确说明缺什么。
          </Text>
        </View>
      </ScrollView>
    </Screen>
  );
}
