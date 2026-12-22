import { router } from "expo-router";
import { Bell } from "lucide-react-native";
import { Pressable, View } from "react-native";

import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { cn } from "@/lib/utils";
import { useNotificationUnreadCount } from "../api";
import { unreadBadgeText } from "../lib/notification-view";

/**
 * 通知铃铛（群聊首页 / 门店群页头共用，唯一入口图标）。
 * 未读 > 0 时右上角红色数字角标（>99 显示 99+）；0 时不占位、不显示灰数字。
 * 数据与通知中心共用同一份查询缓存（useNotificationUnreadCount：30s 轮询 + 回前台刷新）。
 */
export function NotificationBell({
  size = 32,
  iconSize = 16,
  className,
}: {
  size?: number;
  iconSize?: number;
  className?: string;
}) {
  const { data } = useNotificationUnreadCount();
  const count = data?.count ?? 0;
  const badge = unreadBadgeText(count);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={count > 0 ? `通知，${count} 条未读` : "通知"}
      hitSlop={8}
      onPress={() => router.push("/notifications")}
      style={{ width: size, height: size }}
      className={cn("bg-muted items-center justify-center rounded-full active:opacity-80", className)}
    >
      <Icon as={Bell} size={iconSize} className="text-foreground" />
      {badge ? (
        <View
          className="bg-destructive absolute items-center justify-center rounded-full px-1"
          style={{ minWidth: 16, height: 16, top: -4, right: -6 }}
        >
          <Text className="text-[10px] font-bold leading-4 text-white">{badge}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}
