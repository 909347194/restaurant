import { Pressable, View } from "react-native";
import { ChevronRight } from "lucide-react-native";
import type { StoreSales } from "@restaurant/shared";

import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { cn } from "@/lib/utils";
import { DeltaBadge } from "./delta-badge";
import { compactAmount, amount } from "../lib/sales-range";
import { shareOf, storeAverage } from "../lib/store-stats";

/**
 * 「按门店」列表里的一行门店卡。
 *
 * 信息取舍：手机一屏最多容下 5–6 张，所以每张只放四个必须的：
 * 排名 + 店名（谁）、净销售额（多少）、占比条（份额）、环比（在变好还是变坏）；
 * 单数/客单价/退款/折扣压成一行小灰字，扫一眼能读到就行，不再拆行。
 */
export function StoreRankCard({
  rank,
  store,
  totalNet,
  previousNet,
  onPress,
}: {
  rank: number;
  store: StoreSales;
  /** 合计净额（用来算占比；由外部传 summary 的值，保证分母是"全部门店"） */
  totalNet: number;
  /** 该店上一等长区间的净额；未加载/无基期为 null */
  previousNet: number | null;
  onPress: () => void;
}) {
  const share = shareOf(store.netAmount, totalNet);
  const average = storeAverage(store);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${store.storeName}，净销售额 ${store.netAmount} 元`}
      onPress={onPress}
      className="border-border/70 bg-card active:bg-accent rounded-2xl border px-4 py-3"
    >
      <View className="flex-row items-center gap-2.5">
        <View
          className={cn(
            "h-6 w-6 items-center justify-center rounded-full",
            rank <= 3 ? "bg-secondary" : "bg-muted",
          )}
        >
          <Text
            className={cn(
              "text-[11px] font-bold",
              rank <= 3 ? "text-primary" : "text-muted-foreground",
            )}
          >
            {rank}
          </Text>
        </View>
        <Text className="text-foreground flex-1 text-[14px] font-semibold" numberOfLines={1}>
          {store.storeName}
        </Text>
        <DeltaBadge current={store.netAmount} previous={previousNet} />
        <Text className="text-foreground text-[14px] font-bold tabular-nums">
          ¥{amount(store.netAmount)}
        </Text>
        <Icon as={ChevronRight} size={14} className="text-muted-foreground" />
      </View>

      <View className="bg-muted mt-2.5 h-1.5 overflow-hidden rounded-full">
        <View
          className="bg-primary h-full rounded-full"
          style={{ width: `${Math.max(2, Math.round(share * 100))}%` }}
        />
      </View>

      <View className="mt-1.5 flex-row items-center gap-2">
        <Text className="text-muted-foreground text-[11px]">
          占 {(share * 100).toFixed(share >= 0.1 ? 0 : 1)}%
        </Text>
        <Text className="text-muted-foreground text-[11px]">·</Text>
        <Text className="text-muted-foreground text-[11px]">{store.orderCount} 单</Text>
        <Text className="text-muted-foreground text-[11px]">·</Text>
        <Text className="text-muted-foreground text-[11px]">客单 {compactAmount(average)}</Text>
        {store.refundAmount + store.discountAmount > 0 ? (
          <>
            <Text className="text-muted-foreground text-[11px]">·</Text>
            <Text className="text-warning text-[11px]">
              减项 {compactAmount(store.refundAmount + store.discountAmount)}
            </Text>
          </>
        ) : null}
      </View>
    </Pressable>
  );
}
