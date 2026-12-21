import { useEffect } from "react";
import { Modal, Pressable, ScrollView, View } from "react-native";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Megaphone, X } from "lucide-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { sheetFrameStyle, useResponsive } from "@/src/core/ui/responsive";
import type { Announcement } from "@restaurant/shared";

import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { announcementApi, announcementKeys } from "../api";
import { formatMoment, formatWindow, scopeText, signatureText } from "../lib/view";

export interface AnnouncementDetailSheetProps {
  /** 要展示的公告（悬浮条一次展示全部生效的；列表页传单条）；空数组时不渲染 */
  items: Announcement[];
  onClose: () => void;
}

/**
 * 公告详情浮层（只读）。
 *
 * 打开即全部记为已读（幂等 POST /:id/read）；用户点关闭后刷新列表缓存。
 * 不用嵌套 Modal：首页群聊里只可能弹这一层，关闭即卸载。
 */
export function AnnouncementDetailSheet({ items, onClose }: AnnouncementDetailSheetProps) {
  const insets = useSafeAreaInsets();
  const { isWide } = useResponsive();
  const queryClient = useQueryClient();
  const visible = items.length > 0;
  const unreadIds = items.filter((item) => !item.read).map((item) => item.id);
  const unreadKey = unreadIds.join(",");

  const markRead = useMutation({
    mutationFn: async (ids: string[]) => {
      for (const id of ids) await announcementApi.markRead(id);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: announcementKeys.all });
    },
  });

  useEffect(() => {
    if (visible && unreadKey) void markRead.mutateAsync(unreadKey.split(","));
    // 只在打开浮层/未读集合变化时触发；markRead 来自 useMutation，引用稳定
  }, [visible, unreadKey]);

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View className="flex-1 justify-end">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="关闭公告"
          onPress={onClose}
          className="absolute inset-0 bg-black/40"
        />
        <View
          className="bg-background max-h-[78%] rounded-t-3xl"
          style={[
            { paddingBottom: Math.max(insets.bottom, 16) },
            sheetFrameStyle(isWide, insets.bottom),
          ]}
        >
          <View className="border-border flex-row items-center justify-between border-b px-5 pb-3 pt-4">
            <View className="flex-row items-center gap-2">
              <View className="bg-primary/10 h-8 w-8 items-center justify-center rounded-full">
                <Icon as={Megaphone} size={16} className="text-primary" />
              </View>
              <Text className="text-foreground text-[16px] font-bold">
                {items.length > 1 ? `当前公告（${items.length} 条）` : "公告详情"}
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="关闭"
              hitSlop={10}
              onPress={onClose}
              className="bg-muted h-8 w-8 items-center justify-center rounded-full active:opacity-70"
            >
              <Icon as={X} size={16} className="text-foreground" />
            </Pressable>
          </View>

          <ScrollView
            className="px-5"
            contentContainerStyle={{ paddingTop: 16, paddingBottom: 8, gap: 14 }}
            showsVerticalScrollIndicator={false}
          >
            {items.map((item) => (
              <View key={item.id} className="border-border/70 bg-card rounded-2xl border p-4">
                <Text className="text-foreground text-[16px] font-bold leading-6">
                  {item.title}
                </Text>
                <Text className="text-muted-foreground mt-2 text-[13px] leading-6">
                  {item.body}
                </Text>
                <View className="bg-border/70 my-3 h-px" />
                <Text className="text-muted-foreground text-[11px]">
                  {formatWindow(item.startAt, item.endAt)}
                </Text>
                <Text className="text-muted-foreground mt-1 text-[11px]">
                  {signatureText(item)}
                </Text>
                <Text className="text-muted-foreground mt-1 text-[11px]">
                  发布于 {formatMoment(item.createdAt)} · 范围：{scopeText(item)}
                </Text>
                {item.status === "REVOKED" && item.revokedAt ? (
                  <Text className="text-muted-foreground mt-1 text-[11px]">
                    已撤回{item.revokedByName ? `（${item.revokedByName}）` : ""} ·{" "}
                    {formatMoment(item.revokedAt)}
                  </Text>
                ) : null}
              </View>
            ))}
            <Text className="text-muted-foreground text-center text-[11px] leading-5">
              公告由店长或总部在 App / 管理后台发布，到期自动消失；发布与撤回均留痕可追溯
            </Text>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}
