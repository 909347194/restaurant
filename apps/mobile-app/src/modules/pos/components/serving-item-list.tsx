import { ActivityIndicator, Pressable, View } from "react-native";
import { Check, Clock3, Undo2 } from "lucide-react-native";
import type { OrderItem } from "@restaurant/shared";

import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { formatMoney } from "@/src/shared/format/money";
import { formatClock } from "../lib/format";
import { effectiveQuantity, groupServingRows } from "../lib/table-serving";
import { isPendingWeightItem } from "./weight-entry-sheet";

export interface ServingItemListProps {
  items: readonly OrderItem[];
  /** 有前厅写权限且这张单不是已取消 */
  canServe: boolean;
  /** 这张单仍在等叫且尚未叫起：待上菜只读并提示叫起，已上菜的撤销仍可操作 */
  held?: boolean;
  /** 整单已取消：菜品只作留痕，不参与「待上/已上」计数 */
  cancelled?: boolean;
  /** 正在保存的行（逐行独立，互不禁用其他行） */
  savingIds: ReadonlySet<string>;
  onServe: (item: OrderItem) => void;
  onUndoServe: (item: OrderItem) => void;
}

function quantityText(item: OrderItem): string {
  const qty = effectiveQuantity(item);
  if (item.pricingType === "WEIGHTED") {
    return isPendingWeightItem(item) ? "待称重" : `${item.weight}${item.unit}`;
  }
  if (item.weight === null || item.weight === undefined) return `×${qty}`;
  return `${item.weight}${item.unit}`;
}

function effectiveAmount(item: OrderItem): number {
  return Math.max(0, Math.round((item.lineAmount - (item.voidedAmount ?? 0)) * 100) / 100);
}

/** 菜名 + 规格 + 选项 + 单菜备注（三行封装，行高自适应但最少 56） */
function ItemMain({ item, muted }: { item: OrderItem; muted: boolean }) {
  const modifiers = item.modifiersSnapshot ?? [];
  return (
    <View className="min-w-0 flex-1 pr-1">
      <Text
        numberOfLines={2}
        className={`text-[15px] leading-5 ${muted ? "text-muted-foreground line-through decoration-1" : "text-foreground font-semibold"}`}
      >
        {item.goodsName}
        {item.skuName ? <Text className="text-muted-foreground text-[12px]"> · {item.skuName}</Text> : null}
      </Text>
      {modifiers.length > 0 ? (
        <Text numberOfLines={1} className="text-muted-foreground mt-0.5 text-[11px]">
          {modifiers.map((m) => m.optionName).join("、")}
        </Text>
      ) : null}
      {item.remark ? (
        <Text numberOfLines={1} className="text-warning mt-0.5 text-[11px]">
          备注：{item.remark}
        </Text>
      ) : null}
    </View>
  );
}

/**
 * 桌台上的菜品行（上菜主交互）。
 *
 * 设计要点（针对「圈太小、容易点错、点完不知道有没有记上」）：
 * - 未上菜：**整行就是一个 56dp 高的按钮**，右侧再给一个 44dp 高的「上菜」块明示动作；
 *   点哪儿都算这一行，不需要瞄准小圆圈；
 * - 已上菜：整行不可点（不会手滑把已经上过的菜点回未上），只有右侧「撤销」小按钮能改，
 *   撤销是刻意动作，另外还有底部「撤销」条兜底；
 * - 待上排在每张单的最前，已上的沉到下面并标一行「已上 N 道」，退掉的垫底只作留痕；
 * - 保存中只禁用当前行（显示转圈），其他行照常点，连续上多道菜不会被整表卡住。
 */
export function ServingItemList({
  items,
  canServe,
  savingIds,
  onServe,
  onUndoServe,
  cancelled = false,
  held = false,
}: ServingItemListProps) {
  if (cancelled) {
    return (
      <View>
        {items.map((item) => (
          <View key={item.id} className="flex-row items-center gap-2 py-1.5 opacity-60">
            <Text numberOfLines={1} className="text-muted-foreground flex-1 text-[13px] line-through">
              {item.goodsName}
              {item.skuName ? ` · ${item.skuName}` : ""}
            </Text>
            <Text className="text-muted-foreground text-[12px]">
              {item.pricingType === "WEIGHTED"
                ? isPendingWeightItem(item)
                  ? "待称重"
                  : `${item.weight}${item.unit}`
                : `×${item.quantity}`}
            </Text>
            <Text className="bg-muted text-muted-foreground rounded-md px-1.5 py-0.5 text-[10px]">
              已取消
            </Text>
          </View>
        ))}
      </View>
    );
  }

  const { pending, served, voided } = groupServingRows(items);
  const showServedDivider = pending.length > 0 && served.length > 0;
  const showVoidedDivider = voided.length > 0 && (pending.length > 0 || served.length > 0);

  return (
    <View>
      {held && pending.length > 0 ? (
        <View className="mb-1 mt-1 flex-row items-center gap-1.5 rounded-lg bg-sky-500/10 px-2.5 py-1.5">
          <Icon as={Clock3} size={12} className="text-sky-600" />
          <Text className="text-[11px] font-medium text-sky-600">
            等叫中，叫起整桌后才能上菜
          </Text>
        </View>
      ) : null}

      {pending.map((item) => {
        const saving = savingIds.has(item.id);
        const canMark = canServe && !held;
        const row = (
          <>
            <ItemMain item={item} muted={false} />
            <View className="items-end">
              <Text
                className={`text-[13px] font-semibold ${
                  isPendingWeightItem(item) ? "text-warning" : "text-foreground"
                }`}
              >
                {quantityText(item)}
              </Text>
              <Text className="text-muted-foreground mt-0.5 text-[11px]">
                {isPendingWeightItem(item) ? "待录入金额" : formatMoney(effectiveAmount(item))}
              </Text>
            </View>
            <View
              className={`ml-2 h-11 min-w-[66px] flex-row items-center justify-center gap-1 rounded-xl border ${
                saving
                  ? "border-border bg-muted"
                  : held
                    ? "border-sky-500/30 bg-sky-500/10"
                    : canServe
                      ? "border-primary/45 bg-primary/10"
                      : "border-border/60 bg-muted/40"
              }`}
            >
              {saving ? (
                <ActivityIndicator size="small" />
              ) : (
                <>
                  <Icon
                    as={held ? Clock3 : Check}
                    size={15}
                    className={
                      held ? "text-sky-600" : canMark ? "text-primary" : "text-muted-foreground"
                    }
                  />
                  <Text
                    className={`text-[13px] font-semibold ${
                      held ? "text-sky-600" : canMark ? "text-primary" : "text-muted-foreground"
                    }`}
                  >
                    {held ? "等叫" : "上菜"}
                  </Text>
                </>
              )}
            </View>
          </>
        );

        return canMark ? (
          <Pressable
            key={item.id}
            accessibilityRole="button"
            accessibilityLabel={`${item.goodsName}${item.skuName ? ` ${item.skuName}` : ""} ${quantityText(item)}，标记已上`}
            accessibilityState={{ disabled: saving }}
            disabled={saving}
            onPress={() => onServe(item)}
            className="border-border/40 min-h-[56px] flex-row items-center border-b px-0.5 py-2 active:bg-primary/5"
          >
            {row}
          </Pressable>
        ) : (
          <View
            key={item.id}
            accessibilityLabel={
              held
                ? `${item.goodsName}，等叫中，叫起后才能上菜`
                : undefined
            }
            className="border-border/40 min-h-[56px] flex-row items-center border-b px-0.5 py-2"
          >
            {row}
          </View>
        );
      })}

      {showServedDivider ? (
        <View className="flex-row items-center gap-2 pb-1 pt-2.5">
          <Text className="text-muted-foreground text-[11px]">已上 {served.length} 道</Text>
          <View className="bg-border/60 h-px flex-1" />
        </View>
      ) : null}

      {served.map((item) => {
        const saving = savingIds.has(item.id);
        const servedClock = item.servedAt ? formatClock(item.servedAt) : "";
        return (
          <View
            key={item.id}
            className="border-border/40 min-h-[56px] flex-row items-center border-b px-0.5 py-2"
          >
            <View className="min-w-0 flex-1 pr-1">
              <Text
                numberOfLines={2}
                className="text-muted-foreground text-[15px] leading-5 line-through decoration-1"
              >
                {item.goodsName}
                {item.skuName ? (
                  <Text className="text-muted-foreground text-[12px]"> · {item.skuName}</Text>
                ) : null}
              </Text>
              <Text className="text-muted-foreground/80 mt-0.5 text-[11px]">
                {item.servedByName ? `${item.servedByName} ` : ""}
                {servedClock ? `${servedClock} 已上` : "已上"}
              </Text>
            </View>
            <View className="items-end">
              <Text className="text-muted-foreground text-[13px] font-semibold">
                {quantityText(item)}
              </Text>
              <Text className="text-muted-foreground mt-0.5 text-[11px]">
                {formatMoney(effectiveAmount(item))}
              </Text>
            </View>
            {canServe ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${item.goodsName}，撤销已上`}
                accessibilityState={{ disabled: saving }}
                disabled={saving}
                onPress={() => onUndoServe(item)}
                className="border-border ml-2 h-11 min-w-[56px] flex-row items-center justify-center gap-1 rounded-xl border px-2 active:bg-muted"
              >
                {saving ? (
                  <ActivityIndicator size="small" />
                ) : (
                  <>
                    <Icon as={Undo2} size={13} className="text-muted-foreground" />
                    <Text className="text-muted-foreground text-[12px] font-medium">撤销</Text>
                  </>
                )}
              </Pressable>
            ) : (
              <View className="ml-2 h-11 min-w-[56px]" />
            )}
          </View>
        );
      })}

      {showVoidedDivider ? (
        <View className="flex-row items-center gap-2 pb-1 pt-2.5">
          <Text className="text-muted-foreground text-[11px]">退菜 {voided.length} 道</Text>
          <View className="bg-border/60 h-px flex-1" />
        </View>
      ) : null}

      {voided.map((item) => (
        <View
          key={item.id}
          className="flex-row items-center gap-2 py-1.5 opacity-60"
        >
          <View className="min-w-0 flex-1">
            <Text numberOfLines={1} className="text-muted-foreground text-[13px] line-through">
              {item.goodsName}
              {item.skuName ? ` · ${item.skuName}` : ""}
            </Text>
          </View>
          <Text className="text-muted-foreground text-[12px]">×{item.quantity}</Text>
          <Text className="text-muted-foreground rounded-md bg-muted px-1.5 py-0.5 text-[10px]">
            已退
          </Text>
        </View>
      ))}
    </View>
  );
}
