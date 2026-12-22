import { useEffect } from "react";
import { Pressable, View } from "react-native";
import { lightTap } from "@/src/modules/notification/lib/feedback";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Megaphone } from "lucide-react-native";
import type { Announcement } from "@restaurant/shared";

import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { useSessionStore } from "@/src/core/auth/session.store";
import { cn } from "@/lib/utils";
import { announcementApi, announcementKeys } from "../api";
import { hasRecentSystemAlert } from "@/src/modules/notification/lib/push";
import { pickNewAnnouncementIds, remainingHint } from "../lib/view";

/**
 * 会话级的「已见公告」集合（模块级，跨挂载保留）：
 * - 首次拿到生效列表只登记不提示（打开 App 不被旧公告震）；
 * - 之后轮询里出现没见过的公告 id → 轻触感一次（同一公告只提示一次，切页面/重挂载不重复震）；
 * - 若 5 秒内刚有系统远端推送提示（横幅 + 声音/震动），不再叠加 App 内轻触感。
 */
const seenAnnouncementIds = new Set<string>();
/** 已见集合归属的账号：换账号登录时重置基准，避免上一班的「已见」压掉新账号的首次轻触感，或把旧公告当新的振一次 */
let seenOwnerId: string | null = null;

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

  useEffect(() => {
    if (!query.data || !user) return;
    const list = query.data.items;
    if (seenOwnerId !== user.id) {
      seenAnnouncementIds.clear();
      for (const item of list) seenAnnouncementIds.add(item.id);
      seenOwnerId = user.id;
      return;
    }
    const fresh = pickNewAnnouncementIds(seenAnnouncementIds, list);
    if (fresh.length === 0) return;
    for (const id of fresh) seenAnnouncementIds.add(id);
    // 新公告生效：一次轻触感（不发声；公告本身有顶部悬浮条 + 未读红点 + 铃铛角标三重可见提示）
    if (!hasRecentSystemAlert()) lightTap();
  }, [query.data, user]);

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
