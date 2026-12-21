import { Pressable, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Megaphone } from "lucide-react-native";
import type { Announcement } from "@restaurant/shared";

import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { useSessionStore } from "@/src/core/auth/session.store";
import { cn } from "@/lib/utils";
import { announcementApi, announcementKeys } from "../api";
import { remainingHint } from "../lib/view";

export interface AnnouncementBannerProps {
  /** 点击悬浮条：把当前全部生效公告交给页面打开详情浮层 */
  onOpen: (items: Announcement[]) => void;
  className?: string;
}

/**
 * 群聊顶部悬浮公告条（只读、有时效）。
 *
 * 口径（2026-12-21 更新）：公告由店长或总部职能域在 App / Web 管理后台发布；App 加载服务端返回的「当前生效」公告，
 * 渲染在首页群聊顶部；过了时效服务端不再返回，悬浮条自动消失（本组件每 60 秒重取一次，页面刷新也会重取）。
 * - 没有生效公告 → 返回 null，一个像素都不占（不浪费顶部空间）；
 * - 多条同时生效 → 只显示最新一条标题，右侧标「N 条」，点开看全部。
 */
export function AnnouncementBanner({ onOpen, className }: AnnouncementBannerProps) {
  const user = useSessionStore((state) => state.user);
  const query = useQuery({
    queryKey: announcementKeys.active(user?.id ?? null),
    queryFn: () => announcementApi.active(),
    enabled: Boolean(user),
    staleTime: 30_000,
    refetchInterval: 60_000,
  });

  const items = query.data?.items ?? [];
  const first = items[0];
  if (!first) return null;

  const hasUnread = items.some((item) => !item.read);
  const hint = remainingHint(first.endAt);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`公告：${first.title}`}
      onPress={() => onOpen(items)}
      className={cn(
        "bg-primary/8 active:bg-primary/15 flex-row items-center gap-2 px-4 py-2",
        className,
      )}
    >
      <View className="bg-primary/15 h-6 w-6 items-center justify-center rounded-full">
        <Icon as={Megaphone} size={13} className="text-primary" />
        {hasUnread ? (
          <View className="bg-destructive border-card absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full border" />
        ) : null}
      </View>
      <Text
        className="text-foreground flex-1 text-[12.5px] font-semibold leading-4"
        numberOfLines={1}
      >
        {first.title}
      </Text>
      {items.length > 1 ? (
        <View className="bg-primary/15 rounded-full px-1.5 py-0.5">
          <Text className="text-primary text-[10px] font-semibold">{items.length} 条</Text>
        </View>
      ) : hint ? (
        <Text className="text-primary text-[10px] font-medium">{hint}</Text>
      ) : null}
      <Icon as={ChevronRight} size={14} className="text-primary" />
    </Pressable>
  );
}
