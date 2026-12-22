import { ChevronLeft, ChevronRight } from "lucide-react-native";
import { Pressable, View } from "react-native";

import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { cn } from "@/lib/utils";
import { WEEKDAY_LABELS, buildMonthGrid, formatMonthTitle, shiftMonth } from "../lib/calendar";

/**
 * 月历（自绘，零原生依赖）：周一开头、固定 6 行；每格 = 日期圆 + 下方班次短标（早/中/晚/休）。
 *
 * 交互：点日期选中（父组件决定选中态怎么用）；左右箭头翻月（父组件按新月份拉数据）。
 * 版式参考 iOS 日历 / 微信运动日历：白卡、圆日期、极轻的格线感，不加多余边框。
 */
export interface CalendarMarker {
  /** 单字短标：早 / 中 / 晚 / 休 */
  text: string;
  /** 文字色类名（如 text-primary） */
  className: string;
}

export interface MonthCalendarProps {
  /** 当前展示月份 YYYY-MM */
  month: string;
  /** 选中日期 YYYY-MM-DD */
  selectedDate: string;
  /** 今天 YYYY-MM-DD */
  today: string;
  onSelectDate: (date: string) => void;
  onChangeMonth: (month: string) => void;
  /** 某天的班次标记；返回 null 表示未排 */
  markerFor?: (date: string) => CalendarMarker | null;
}

const CELL_WIDTH = `${100 / 7}%` as const;

export function MonthCalendar({
  month,
  selectedDate,
  today,
  onSelectDate,
  onChangeMonth,
  markerFor,
}: MonthCalendarProps) {
  const cells = buildMonthGrid(month);

  return (
    <View className="border-border/70 bg-card rounded-3xl border p-3">
      {/* 月份切换 */}
      <View className="mb-2 flex-row items-center justify-between px-1">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="上个月"
          hitSlop={8}
          onPress={() => onChangeMonth(shiftMonth(month, -1))}
          className="bg-muted active:opacity-70 h-8 w-8 items-center justify-center rounded-full"
        >
          <Icon as={ChevronLeft} size={18} className="text-foreground" />
        </Pressable>
        <Text className="text-foreground text-[16px] font-bold">{formatMonthTitle(month)}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="下个月"
          hitSlop={8}
          onPress={() => onChangeMonth(shiftMonth(month, 1))}
          className="bg-muted active:opacity-70 h-8 w-8 items-center justify-center rounded-full"
        >
          <Icon as={ChevronRight} size={18} className="text-foreground" />
        </Pressable>
      </View>

      {/* 星期表头 */}
      <View className="flex-row pb-1">
        {WEEKDAY_LABELS.map((label) => (
          <View key={label} style={{ width: CELL_WIDTH }} className="items-center py-1">
            <Text className="text-muted-foreground text-[11px] font-medium">{label}</Text>
          </View>
        ))}
      </View>

      {/* 42 格 */}
      <View className="flex-row flex-wrap">
        {cells.map((cell) => {
          const selected = cell.date === selectedDate;
          const isToday = cell.date === today;
          const marker = markerFor?.(cell.date) ?? null;
          return (
            <Pressable
              key={cell.date}
              accessibilityRole="button"
              accessibilityLabel={cell.date}
              accessibilityState={{ selected }}
              style={{ width: CELL_WIDTH }}
              onPress={() => onSelectDate(cell.date)}
              className="items-center pb-0.5 pt-1"
            >
              <View
                className={cn(
                  "h-9 w-9 items-center justify-center rounded-full",
                  selected ? "bg-primary" : isToday ? "border-primary border" : "",
                )}
              >
                <Text
                  className={cn(
                    "text-[14px] font-semibold",
                    selected
                      ? "text-primary-foreground"
                      : cell.inMonth
                        ? "text-foreground"
                        : "text-muted-foreground/50",
                  )}
                >
                  {cell.day}
                </Text>
              </View>
              {/* 班次短标：固定占位高度，避免有/无排班的格子高低不齐 */}
              <View className="h-4 items-center justify-center">
                {marker ? (
                  <Text
                    className={cn(
                      "text-[10px] font-bold leading-4",
                      !cell.inMonth ? "opacity-50" : "",
                      marker.className,
                    )}
                  >
                    {marker.text}
                  </Text>
                ) : null}
              </View>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
