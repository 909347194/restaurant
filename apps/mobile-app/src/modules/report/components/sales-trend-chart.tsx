import { useMemo, useState } from "react";
import { Pressable, View } from "react-native";
import type { SalesTrendPoint } from "@restaurant/shared";

import { Text } from "@/components/ui/text";
import { cn } from "@/lib/utils";
import { amount, compactAmount, trendLabel } from "../lib/sales-range";

/**
 * 销售趋势图（纯 View 自绘柱状，不引图表库）。
 *
 * 为什么不用图表库：需求只有「按日/月看走势」，柱状足够；SVG 折线要处理触摸命中、
 * 轴线与标签避让，代码量反而更多，而 View 柱状天生按 flex 等比排布、触摸就是 Pressable。
 * 只看「有没有峰谷」和「哪一天最高」——这正是店长在手机上要的两件事。
 */
export interface SalesTrendChartProps {
  points: SalesTrendPoint[];
  /** 单位提示：订单数一起展示在选中详情里 */
  className?: string;
}

const CHART_HEIGHT = 132;

export function SalesTrendChart({ points, className }: SalesTrendChartProps) {
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);

  const max = useMemo(() => Math.max(...points.map((p) => p.totalAmount), 0), [points]);
  const total = useMemo(() => points.reduce((sum, p) => sum + p.totalAmount, 0), [points]);
  const peakIndex = useMemo(() => {
    if (points.length === 0) return -1;
    return points.reduce(
      (best, point, index) => (point.totalAmount > points[best]!.totalAmount ? index : best),
      0,
    );
  }, [points]);

  const activeIndex = selectedIndex ?? (peakIndex >= 0 ? peakIndex : null);
  const active = activeIndex !== null ? points[activeIndex] : null;

  if (points.length === 0) {
    return (
      <View className={cn("border-border/70 bg-card rounded-3xl border p-4", className)}>
        <Text className="text-foreground text-[15px] font-semibold">销售趋势</Text>
        <Text className="text-muted-foreground mt-2 text-[12px]">该区间没有销售记录</Text>
      </View>
    );
  }

  // X 轴标签抽稀：格子太密时只保留首尾与等分点，避免文字糊成一片
  const labelStep = points.length <= 7 ? 1 : Math.ceil(points.length / 5);

  return (
    <View className={cn("border-border/70 bg-card rounded-3xl border p-4", className)}>
      <View className="flex-row items-baseline justify-between">
        <Text className="text-foreground text-[15px] font-semibold">销售趋势</Text>
        <Text className="text-muted-foreground text-[11px]">
          区间合计 {amount(total)} 元 · 峰值 {compactAmount(max)}
        </Text>
      </View>

      {/* 选中/峰值点详情：默认显示峰值那一天，点哪根柱子看哪根 */}
      {active ? (
        <View className="bg-secondary mt-3 flex-row items-center justify-between rounded-2xl px-3 py-2">
          <Text className="text-foreground text-[12px] font-semibold">
            {trendLabel(active.label)}
            {activeIndex === peakIndex ? " · 峰值" : ""}
          </Text>
          <Text className="text-primary text-[13px] font-bold">
            {amount(active.totalAmount)} 元
          </Text>
          <Text className="text-muted-foreground text-[11px]">{active.orderCount} 单</Text>
        </View>
      ) : null}

      <View className="mt-3" style={{ height: CHART_HEIGHT }}>
        <View className="flex-1 flex-row items-end gap-[3px]">
          {points.map((point, index) => {
            const ratio = max > 0 ? point.totalAmount / max : 0;
            // 有值但很低的柱子至少留 3 像素，否则店长会以为当天没营业
            const height = point.totalAmount > 0 ? Math.max(3, ratio * (CHART_HEIGHT - 8)) : 2;
            const isActive = index === activeIndex;
            return (
              <Pressable
                key={`${point.label}-${index}`}
                accessibilityRole="button"
                accessibilityLabel={`${trendLabel(point.label)} 销售额 ${amount(point.totalAmount)} 元，${point.orderCount} 单`}
                onPress={() => setSelectedIndex(index)}
                className="flex-1 items-center justify-end"
                style={{ height: CHART_HEIGHT }}
              >
                <View
                  className={cn(
                    "w-full rounded-t-[3px]",
                    point.totalAmount > 0
                      ? isActive
                        ? "bg-primary"
                        : "bg-primary/35"
                      : "bg-muted",
                  )}
                  style={{ height }}
                />
              </Pressable>
            );
          })}
        </View>
      </View>

      <View className="mt-1.5 flex-row">
        {points.map((point, index) => (
          <View key={`label-${point.label}-${index}`} className="flex-1 items-center">
            {index % labelStep === 0 || index === points.length - 1 ? (
              <Text className="text-muted-foreground text-[10px]">{trendLabel(point.label)}</Text>
            ) : null}
          </View>
        ))}
      </View>
    </View>
  );
}
