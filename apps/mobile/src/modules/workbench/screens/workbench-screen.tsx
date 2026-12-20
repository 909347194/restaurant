import { RefreshControl, View } from "react-native";
import { Bell, UtensilsCrossed } from "lucide-react-native";

import { Badge } from "@/components/ui/badge";
import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { ScreenScroll } from "@/src/core/ui/screen";
import { useSessionStore } from "@/src/core/auth/session.store";
import { reloadProfile } from "@/src/core/auth/session.actions";
import { isHeadquarters, isStoreManagement, roleLabels } from "@/src/core/permissions/access";
import { useCallback, useState } from "react";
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
 * 工作台（首页）。
 *
 * 一个页面服务老板/店长/厨师长/经理/财务/员工/超管全部角色：入口由 entries.ts 的
 * visible 谓词裁剪，页面本身不写任何 if (role === ...)，避免随角色增加而长成沼泽。
 */
export function WorkbenchScreen() {
  const user = useSessionStore((state) => state.user);
  const [refreshing, setRefreshing] = useState(false);
  const sections = buildWorkbench(user);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await reloadProfile();
    setRefreshing(false);
  }, []);

  return (
    <ScreenScroll
      bottomInset={96}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} />}
    >
      <View className="mt-2 flex-row items-center gap-3">
        <View className="bg-primary h-12 w-12 items-center justify-center rounded-2xl">
          <Icon as={UtensilsCrossed} size={22} className="text-primary-foreground" />
        </View>
        <View className="flex-1">
          <Text variant="h3" className="text-[22px] leading-7">
            {greeting()}，{user?.name ?? "员工"}
          </Text>
          <Text variant="muted" className="mt-1">
            {roleLabels(user).join(" · ") || "—"}
          </Text>
        </View>
        <View className="bg-muted h-9 w-9 items-center justify-center rounded-full">
          <Icon as={Bell} size={18} className="text-muted-foreground" />
        </View>
      </View>

      <View className="mt-3 flex-row flex-wrap gap-2">
        <Badge variant="secondary">
          <Text>工号 {user?.employeeNo ?? "—"}</Text>
        </Badge>
        {isStoreManagement(user) ? (
          <Badge variant="outline">
            <Text>门店管理层</Text>
          </Badge>
        ) : null}
        {isHeadquarters(user) ? (
          <Badge variant="outline">
            <Text>总部视角（跨店只读）</Text>
          </Badge>
        ) : null}
      </View>

      {sections.map((section) => (
        <View key={section.group} className="mt-7">
          <Text variant="large" className="mb-3">
            {section.label}
          </Text>
          <View className="flex-row flex-wrap justify-between gap-y-3">
            {section.entries.map((entry) => (
              <EntryTile key={entry.key} entry={entry} />
            ))}
          </View>
        </View>
      ))}

      <Text variant="muted" className="mt-8 text-center text-xs leading-5">
        带「待接入」角标的功能，后端接口尚未落地，页面会明确说明缺什么。
      </Text>
    </ScreenScroll>
  );
}
