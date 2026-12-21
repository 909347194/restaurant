import { View } from "react-native";
import type { StoreChatMessage } from "@restaurant/shared";

import { Text } from "@/components/ui/text";
import { cn } from "@/lib/utils";
import { formatChatTime, hqRoleBadge } from "../lib/format";
import { NameAvatar } from "./name-avatar";

/**
 * 群聊消息气泡（对讲机式轻量展示，不做已读/回复/表情等复杂 IM 能力）：
 * - 别人：左侧文字头像 + 姓名（仅总部职能账号带「总部-超管 / 总部-财务」角标，门店角色不标职称）+ 白底气泡；
 * - 自己：右侧深绿气泡（白字），头像仍在最右，信息层级与微信一致；
 * - 时间分隔只在首条或间隔 > 5 分钟时出现，避免短句刷屏。
 */
export interface ChatMessageBubbleProps {
  message: StoreChatMessage;
  own: boolean;
  showTime: boolean;
  pending?: boolean;
}

export function ChatMessageBubble({
  message,
  own,
  showTime,
  pending = false,
}: ChatMessageBubbleProps) {
  // 只给总部职能部门挂角标；门店侧职称（店长/厨师长/经理/员工…）不显示
  const roleLabel = own ? null : hqRoleBadge(message.senderRoles);

  return (
    <View>
      {showTime ? (
        <View className="my-3 items-center">
          <View className="bg-muted/80 rounded-full px-3 py-1">
            <Text className="text-muted-foreground text-[11px]">
              {formatChatTime(message.createdAt)}
            </Text>
          </View>
        </View>
      ) : null}

      <View className={cn("mb-3 flex-row items-start gap-2.5", own && "flex-row-reverse")}>
        <NameAvatar name={message.senderName} size={34} />

        <View className={cn("flex-1", own ? "items-end" : "items-start")}>
          {!own ? (
            <View className="mb-1 flex-row items-center gap-1.5 px-1">
              <Text className="text-foreground/80 text-[12px] font-medium" numberOfLines={1}>
                {message.senderName}
              </Text>
              {roleLabel ? (
                <View className="border-primary/25 bg-primary/5 rounded-[5px] border px-1.5 py-[1px]">
                  <Text className="text-primary text-[10px] font-medium leading-[15px]">
                    {roleLabel}
                  </Text>
                </View>
              ) : null}
            </View>
          ) : null}

          <View
            className={cn(
              "max-w-[82%] rounded-3xl px-4 py-2.5",
              own ? "bg-primary rounded-br-md" : "border-border/70 bg-card rounded-bl-md border",
              pending && "opacity-60",
            )}
          >
            <Text
              className={cn(
                "text-[15px] leading-[22px]",
                own ? "text-primary-foreground" : "text-foreground",
              )}
            >
              {message.content}
            </Text>
          </View>

          {pending ? (
            <Text className="text-muted-foreground mt-1 px-1 text-[10px]">发送中…</Text>
          ) : null}
        </View>
      </View>
    </View>
  );
}
