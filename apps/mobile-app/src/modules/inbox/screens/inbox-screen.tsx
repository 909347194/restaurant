import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { Bell, ChevronRight, MessageSquare } from "lucide-react-native";
import type { LucideIcon } from "lucide-react-native";

import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { Screen } from "@/src/core/ui/screen";
import { PendingFeature } from "@/src/core/ui/pending-feature";
import { featureState } from "@/src/core/features/availability";
import { cn } from "@/lib/utils";

type Category = "all" | "chat" | "notice";

const CATEGORIES: readonly { key: Category; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "chat", label: "门店群" },
  { key: "notice", label: "系统通知" },
];

interface InboxRow {
  key: string;
  category: Exclude<Category, "all">;
  title: string;
  subtitle: string;
  icon: LucideIcon;
}

/** 会话行：后端还没有消息表，因此不造假会话——只列两类将来会出现会话的入口，统一标"待接入" */
const ROWS: readonly InboxRow[] = [
  { key: "chat", category: "chat", title: "门店群", subtitle: "本店员工群 · 同店自动建群", icon: MessageSquare },
  { key: "notice", category: "notice", title: "系统通知", subtitle: "排班变更、公告与点餐提醒", icon: Bell },
];

/**
 * 消息 Tab · 视觉参考微信消息页 + 抖音顶部频道：
 * 顶部大标题（左对齐粗体）；下面一行胶囊频道（全部 / 门店群 / 系统通知，可点切换过滤）；
 * 会话列表是一张白底大圆角卡片，每行左侧 44pt 圆角图标底 + 标题副标题 + 右侧"待接入"胶囊。
 * 没有未读数据时不画红点（不造假数据），将来接上消息表直接在同一行结构上加角标。
 */
export function InboxScreen() {
  const [category, setCategory] = useState<Category>("all");
  const chat = featureState("storeChat");
  const announcement = featureState("announcement");
  const rows = ROWS.filter((row) => category === "all" || row.category === category);

  return (
    <Screen>
      <ScrollView
        className="bg-background flex-1"
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 112 }}
        showsVerticalScrollIndicator={false}
      >
        <View className="pb-1 pt-3">
          <Text className="text-foreground text-[28px] font-bold leading-9 tracking-tight">消息</Text>
          <Text className="text-muted-foreground mt-1 text-[13px]">门店群与系统通知</Text>
        </View>

        {/* 顶部频道胶囊（类抖音顶部频道） */}
        <View className="mt-4 flex-row gap-2">
          {CATEGORIES.map((item) => {
            const active = item.key === category;
            return (
              <Pressable
                key={item.key}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                onPress={() => setCategory(item.key)}
                className={cn(
                  "rounded-full px-4 py-2",
                  active ? "bg-primary" : "bg-card border-border/70 border active:bg-accent/70",
                )}
              >
                <Text
                  className={cn(
                    "text-[13px]",
                    active ? "text-primary-foreground font-semibold" : "text-muted-foreground font-medium",
                  )}
                >
                  {item.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <View className="border-border/70 bg-card mt-4 overflow-hidden rounded-3xl border">
          {rows.map((row, index) => (
            <View key={row.key}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${row.title}（待接入）`}
                className="active:bg-accent/60 flex-row items-center gap-3 px-4 py-4"
              >
                <View
                  className={cn(
                    "h-11 w-11 items-center justify-center rounded-2xl",
                    row.category === "chat" ? "bg-primary/10" : "bg-warning/10",
                  )}
                >
                  <Icon
                    as={row.icon}
                    size={20}
                    className={row.category === "chat" ? "text-primary" : "text-warning"}
                  />
                </View>
                <View className="flex-1">
                  <Text className="text-foreground text-[15px] font-semibold">{row.title}</Text>
                  <Text className="text-muted-foreground mt-0.5 text-[12px]">{row.subtitle}</Text>
                </View>
                <View className="bg-muted rounded-full px-2.5 py-1">
                  <Text className="text-muted-foreground text-[11px] font-medium">待接入</Text>
                </View>
                <Icon as={ChevronRight} size={16} className="text-muted-foreground" />
              </Pressable>
              {index === rows.length - 1 ? null : <View className="bg-border/70 ml-[68px] h-px" />}
            </View>
          ))}
        </View>

        <PendingFeature title="门店群与通知" state={chat} className="mt-5" />

        <Text className="text-muted-foreground mt-4 px-1 text-[12px] leading-5">{announcement.note}</Text>
      </ScrollView>
    </Screen>
  );
}
