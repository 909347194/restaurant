import { useMemo } from "react";
import { Pressable, View } from "react-native";
import { Users } from "lucide-react-native";

import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Text } from "@/components/ui/text";
import { openTablePartyOptions } from "../lib/party-options";

export interface TableOpenFieldsProps {
  /** 当前选中人数 */
  partySize: number;
  onPartySizeChange: (size: number) => void;
  /** 开台备注（选填，如：靠窗、有小孩） */
  remark: string;
  onRemarkChange: (text: string) => void;
  /** 桌容量（座位数）：只用于补 >12 的快捷档位与展示，不做「人数不能超过座位」的硬限制（加椅很常见） */
  capacity?: number | null;
  disabled?: boolean;
}

/**
 * 开台表单（就餐人数 + 开台备注）——App 里唯一的开台表单：
 * 「门店」Tab 桌卡开台（TableDetailSheet）与「点单」Tab 选桌开台（DineInSheet）都用这一份
 * （设计文档 §3.4-2：选空闲桌就地选人数开台，与门店现场同一个开台表单组件）。
 */
export function TableOpenFields({
  partySize,
  onPartySizeChange,
  remark,
  onRemarkChange,
  capacity,
  disabled = false,
}: TableOpenFieldsProps) {
  const options = useMemo(() => openTablePartyOptions(capacity), [capacity]);

  return (
    <View className="gap-2">
      <View className="flex-row items-center justify-between">
        <Text className="text-foreground text-[13px] font-semibold">就餐人数</Text>
        <View className="flex-row items-center gap-1">
          <Icon as={Users} size={13} className="text-muted-foreground" />
          <Text className="text-muted-foreground text-[11px]">
            已选 {partySize} 人{capacity ? ` · ${capacity} 座` : ""}
          </Text>
        </View>
      </View>
      <View className="flex-row flex-wrap gap-1.5">
        {options.map((count) => {
          const selected = count === partySize;
          return (
            <Pressable
              key={count}
              accessibilityRole="button"
              accessibilityLabel={`${count} 人`}
              accessibilityState={{ selected }}
              disabled={disabled}
              onPress={() => onPartySizeChange(count)}
              className={`h-9 min-w-[38px] items-center justify-center rounded-xl px-2 active:opacity-80 ${
                selected ? "bg-primary" : "bg-muted"
              }`}
            >
              <Text
                className={`text-[13px] font-semibold ${
                  selected ? "text-primary-foreground" : "text-foreground"
                }`}
              >
                {count}
              </Text>
            </Pressable>
          );
        })}
      </View>
      <Input
        placeholder="备注（选填，如：靠窗、有小孩）"
        value={remark}
        onChangeText={onRemarkChange}
        maxLength={200}
        editable={!disabled}
        accessibilityLabel="开台备注"
      />
    </View>
  );
}
