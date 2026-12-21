import { useMemo, useState } from "react";
import { Pressable, RefreshControl, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { ChartColumn, Lock, Receipt, RefreshCw, TrendingDown, Wallet } from "lucide-react-native";

import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { useSessionStore } from "@/src/core/auth/session.store";
import { canViewSalesReport } from "@/src/core/permissions/access";
import { InlineError } from "@/src/core/ui/inline-error";
import { LoadingState } from "@/src/core/ui/loading";
import { ScreenScroll } from "@/src/core/ui/screen";
import { ScreenHeader } from "@/src/core/ui/screen-header";
import { readableError } from "@/src/modules/pos/lib/format";
import { cn } from "@/lib/utils";
import { reportApi, reportKeys } from "../api";
import { SalesTrendChart } from "../components/sales-trend-chart";
import {
  RANGE_OPTIONS,
  amount,
  compactAmount,
  daysBetween,
  quantity,
  rangeText,
  resolveRange,
  type RangeKey,
} from "../lib/sales-range";

/**
 * 经营数据（App，只读）。
 *
 * 数据：GET /reports/sales，服务端按 `report:sales:read` + 组织子树数据范围过滤，
 * 端上不做也不该做范围判断（店长只可能拿到本店，总部/财务才是多店）。
 *
 * 版式按店长在手机上的看法排：先给「这段时间赚了多少」，再给走势，
 * 然后才是门店对比与商品排行 —— 反过来（先表格后结论）在手机上没法看。
 * 退款与折扣单独列出，是因为净销售额和流水对不上时，这两项是唯一能解释差额的口径。
 */
const RANGE_STORAGE_DEFAULT: RangeKey = "DAYS_30";

export function ReportScreen({ embedded = false }: { embedded?: boolean } = {}) {
  const user = useSessionStore((state) => state.user);
  const sessionStatus = useSessionStore((state) => state.status);
  const allowed = canViewSalesReport(user);

  const [rangeKey, setRangeKey] = useState<RangeKey>(RANGE_STORAGE_DEFAULT);
  const range = useMemo(() => resolveRange(rangeKey), [rangeKey]);

  const query = useQuery({
    queryKey: reportKeys.sales({ startDate: range.startDate, endDate: range.endDate }),
    queryFn: () => reportApi.sales({ startDate: range.startDate, endDate: range.endDate }),
    enabled: sessionStatus === "authenticated" && allowed,
    staleTime: 60_000,
  });

  const report = query.data ?? null;
  const errorMessage = query.isError ? readableError(query.error, "经营数据加载失败") : null;

  if (!allowed) {
    return (
      <ScreenScroll bottomInset={embedded ? 112 : 24}>
        <ScreenHeader title="经营数据" description="本店销售与客单概览" showBack={!embedded} />
        <View className="border-border/70 bg-card items-center rounded-3xl border px-5 py-10">
          <View className="bg-muted h-14 w-14 items-center justify-center rounded-full">
            <Icon as={Lock} size={22} className="text-muted-foreground" />
          </View>
          <Text className="text-foreground mt-3 text-[15px] font-semibold">没有查看权限</Text>
          <Text className="text-muted-foreground mt-1 text-center text-[12px] leading-4">
            经营数据只对店长、经理、厨师长与财务/总部开放；需要查看请找店长或总部开通
          </Text>
        </View>
      </ScreenScroll>
    );
  }

  const summary = report?.summary;
  // 门店列表按净销售额重排：服务端是按流水（totalAmount）排的，而这里展示与排序都用净额，
  // 不重排会出现「下面那个数更大却排在上面」的观感问题
  const storesByNet = useMemo(
    () => [...(report?.byStore ?? [])].sort((a, b) => b.netAmount - a.netAmount),
    [report?.byStore],
  );
  const multiStore = storesByNet.length > 1;

  return (
    <ScreenScroll
      bottomInset={embedded ? 112 : 32}
      refreshControl={
        <RefreshControl
          refreshing={query.isRefetching}
          onRefresh={() => void query.refetch()}
          tintColor="#677383"
        />
      }
    >
      <ScreenHeader
        title="经营数据"
        description={multiStore ? "跨店汇总 · 由数据范围决定" : "本店销售与客单概览"}
        showBack={!embedded}
      />

      {/* 区间快捷：手机上一秒切换才是刚需，不做日期选择器 */}
      <View className="mb-3 flex-row gap-2 px-1">
        {RANGE_OPTIONS.map((option) => {
          const active = option.key === rangeKey;
          return (
            <Pressable
              key={option.key}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              onPress={() => setRangeKey(option.key)}
              className={cn(
                "flex-1 items-center rounded-full py-2",
                active ? "bg-primary" : "bg-muted",
              )}
            >
              <Text
                className={cn(
                  "text-[12px] font-semibold",
                  active ? "text-primary-foreground" : "text-muted-foreground",
                )}
              >
                {option.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {query.isLoading ? <LoadingState label="正在汇总销售数据…" /> : null}

      {errorMessage ? (
        <View>
          <InlineError message={errorMessage} className="mt-0" />
          <Button
            variant="outline"
            size="sm"
            className="mt-3 self-start"
            onPress={() => void query.refetch()}
          >
            <Icon as={RefreshCw} size={14} className="text-foreground" />
            <Text>重试</Text>
          </Button>
        </View>
      ) : null}

      {summary ? (
        <>
          <Text className="text-muted-foreground mb-2 px-1 text-[11px]">
            {rangeText(range)} · 共 {daysBetween(range)} 天
          </Text>

          {/* 主数字：净销售额。它是扣过退款与折扣的「真到手」口径 */}
          <View className="bg-primary rounded-3xl p-5">
            <View className="flex-row items-center gap-1.5">
              <Icon as={Wallet} size={13} className="text-primary-foreground/80" />
              <Text className="text-primary-foreground/80 text-[12px]">净销售额</Text>
            </View>
            <Text className="text-primary-foreground mt-1.5 text-[30px] font-bold tracking-tight">
              ¥{amount(summary.netAmount)}
            </Text>
            <View className="mt-3 flex-row gap-4">
              <SummaryInline label="原始流水" value={`¥${compactAmount(summary.totalAmount)}`} />
              <SummaryInline label="订单数" value={`${summary.orderCount} 单`} />
              <SummaryInline
                label="客单价"
                value={`¥${compactAmount(summary.averageOrderAmount)}`}
              />
            </View>
          </View>

          {/* 退款/折扣：净额与流水对不上时的解释项，负号明确 */}
          <View className="mt-3 flex-row gap-3">
            <MetricCard
              icon={TrendingDown}
              label="退款 + 退菜"
              value={`-${amount(summary.refundAmount)}`}
              tone={summary.refundAmount > 0 ? "warning" : "muted"}
            />
            <MetricCard
              icon={Receipt}
              label="折扣"
              value={`-${amount(summary.discountAmount)}`}
              tone={summary.discountAmount > 0 ? "warning" : "muted"}
            />
          </View>

          <SalesTrendChart points={report?.trend ?? []} className="mt-3" />

          {/* 门店对比只在多店视角（总部/财务）出现；单店角色看到只有一行的表格纯属噪音 */}
          {multiStore ? (
            <View className="border-border/70 bg-card mt-3 rounded-3xl border p-4">
              <View className="flex-row items-center gap-1.5">
                <Text className="text-foreground text-[15px] font-semibold">门店对比</Text>
                <Text className="text-muted-foreground ml-auto text-[11px]">按净销售额</Text>
              </View>
              <View className="mt-3 gap-2.5">
                {storesByNet.map((store) => {
                  const share =
                    (report?.summary.netAmount ?? 0) > 0
                      ? Math.max(0, Math.min(1, store.netAmount / (report?.summary.netAmount ?? 1)))
                      : 0;
                  return (
                    <View key={store.storeId}>
                      <View className="flex-row items-baseline justify-between">
                        <Text
                          className="text-foreground flex-1 text-[13px] font-medium"
                          numberOfLines={1}
                        >
                          {store.storeName}
                        </Text>
                        <Text className="text-foreground text-[13px] font-semibold">
                          ¥{amount(store.netAmount)}
                        </Text>
                      </View>
                      <View className="bg-muted mt-1.5 h-1.5 overflow-hidden rounded-full">
                        <View
                          className="bg-primary h-full rounded-full"
                          style={{ width: `${Math.round(share * 100)}%` }}
                        />
                      </View>
                      <Text className="text-muted-foreground mt-1 text-[11px]">
                        {store.orderCount} 单 · 流水 {compactAmount(store.totalAmount)} · 退款{" "}
                        {compactAmount(store.refundAmount)} · 折扣{" "}
                        {compactAmount(store.discountAmount)}
                      </Text>
                    </View>
                  );
                })}
              </View>
            </View>
          ) : null}

          {/* 商品排行：只给前 8，手机上一屏能看完，完整榜在管理端看 */}
          {(report?.byGoods.length ?? 0) > 0 ? (
            <View className="border-border/70 bg-card mt-3 rounded-3xl border p-4">
              <View className="flex-row items-center gap-1.5">
                <Icon as={ChartColumn} size={14} className="text-muted-foreground" />
                <Text className="text-foreground text-[15px] font-semibold">商品排行</Text>
                <Text className="text-muted-foreground ml-auto text-[11px]">按销售额</Text>
              </View>
              <View className="mt-3 gap-2.5">
                {(report?.byGoods ?? []).slice(0, 8).map((goods, index) => (
                  <View
                    key={`${goods.goodsName}-${index}`}
                    className="flex-row items-center gap-2.5"
                  >
                    <View
                      className={cn(
                        "h-6 w-6 items-center justify-center rounded-full",
                        index < 3 ? "bg-secondary" : "bg-muted",
                      )}
                    >
                      <Text
                        className={cn(
                          "text-[11px] font-bold",
                          index < 3 ? "text-primary" : "text-muted-foreground",
                        )}
                      >
                        {index + 1}
                      </Text>
                    </View>
                    <Text className="text-foreground flex-1 text-[13px]" numberOfLines={1}>
                      {goods.goodsName}
                    </Text>
                    <Text className="text-muted-foreground text-[11px]">
                      {quantity(goods.quantity)}
                      {goods.unit}
                    </Text>
                    <Text className="text-foreground w-[74px] text-right text-[13px] font-semibold">
                      ¥{amount(goods.lineAmount)}
                    </Text>
                  </View>
                ))}
              </View>
            </View>
          ) : null}

          {summary.orderCount === 0 ? (
            <Text className="text-muted-foreground mt-4 text-center text-[11px]">
              该区间没有已收款订单；换一个时间段看看
            </Text>
          ) : null}
        </>
      ) : null}
    </ScreenScroll>
  );
}

function SummaryInline({ label, value }: { label: string; value: string }) {
  return (
    <View>
      <Text className="text-primary-foreground/70 text-[10px]">{label}</Text>
      <Text className="text-primary-foreground mt-0.5 text-[13px] font-semibold">{value}</Text>
    </View>
  );
}

function MetricCard({
  icon,
  label,
  value,
  tone,
}: {
  icon: typeof Wallet;
  label: string;
  value: string;
  tone: "warning" | "muted";
}) {
  return (
    <View className="border-border/70 bg-card flex-1 rounded-3xl border p-3.5">
      <View className="flex-row items-center gap-1.5">
        <Icon
          as={icon}
          size={12}
          className={tone === "warning" ? "text-warning" : "text-muted-foreground"}
        />
        <Text className="text-muted-foreground text-[11px]">{label}</Text>
      </View>
      <Text
        className={cn(
          "mt-1.5 text-[17px] font-bold",
          tone === "warning" ? "text-warning" : "text-foreground",
        )}
      >
        {value}
      </Text>
    </View>
  );
}
