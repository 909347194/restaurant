import { useCallback, useMemo, useState } from "react";
import { Pressable, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import {
  ChartColumn,
  ChevronLeft,
  ChevronRight,
  Lock,
  Receipt,
  RefreshCw,
  Store,
  TrendingDown,
  Wallet,
} from "lucide-react-native";

import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { useSessionStore } from "@/src/core/auth/session.store";
import { canViewSalesReport, isHeadquarters } from "@/src/core/permissions/access";
import { InlineError } from "@/src/core/ui/inline-error";
import { LoadingState } from "@/src/core/ui/loading";
import { ScreenScroll } from "@/src/core/ui/screen";
import { appRefreshControl } from "@/src/core/ui/refresh-control";
import { useRefreshOnFocus } from "@/src/core/query/use-refresh-on-focus";
import { ScreenHeader } from "@/src/core/ui/screen-header";
import { Segmented } from "@/src/core/ui/segmented";
import { readableError } from "@/src/modules/pos/lib/format";
import { cn } from "@/lib/utils";
import { reportApi, reportKeys } from "../api";
import { DeltaBadge } from "../components/delta-badge";
import { RangePills } from "../components/range-pills";
import { SalesTrendChart } from "../components/sales-trend-chart";
import { StoreRankCard } from "../components/store-rank-card";
import {
  amount,
  compactAmount,
  daysBetween,
  previousRange,
  quantity,
  rangeText,
  resolveRange,
  type RangeKey,
} from "../lib/sales-range";
import { STORE_SORT_OPTIONS, shareOf, sortStores, type StoreSortKey } from "../lib/store-stats";

/**
 * 经营数据（App，只读）。
 *
 * 两种视角共用一页，但信息层级按「谁在看」分开：
 * - **门店视角**（店长/经理/厨师长，工作台进来）：本店这段时间赚了多少 → 走势 → 商品排行；
 *   门店对比不出现（只有一行的对比表纯属噪音）。
 * - **总部视角**（底部「数据」Tab）分两层：
 *   ① **全部门店**——合计：净额 + 环比、退款/折扣、走势、门店排行（Top 5，可点进去）、商品排行；
 *   ② **按门店**——一家一张卡，可切排序（净销售额 / 订单数 / 客单价），点进单店；
 *   进单店后头部出现「‹ 全部门店」面包屑，随时回来。
 *
 * 数据全部来自 `GET /reports/sales`（服务端按 `report:sales:read` + 组织子树范围过滤，storeId 越界 403）。
 * 环比 = 同接口对「上一个等长区间」再取一次；端上不做任何金额重算，只做展示与排序。
 */
const RANGE_DEFAULT: RangeKey = "DAYS_30";

type HeadquarterView = "ALL" | "STORES";

export function ReportScreen({ embedded = false }: { embedded?: boolean } = {}) {
  const user = useSessionStore((state) => state.user);
  const sessionStatus = useSessionStore((state) => state.status);
  const allowed = canViewSalesReport(user);
  const headquarters = isHeadquarters(user);

  const [rangeKey, setRangeKey] = useState<RangeKey>(RANGE_DEFAULT);
  const range = useMemo(() => resolveRange(rangeKey), [rangeKey]);
  const prevRange = useMemo(() => previousRange(range), [range]);

  const [view, setView] = useState<HeadquarterView>("ALL");
  const [drillStoreId, setDrillStoreId] = useState<string | null>(null);
  const [sortKey, setSortKey] = useState<StoreSortKey>("NET");

  const enabled = sessionStatus === "authenticated" && allowed;

  const query = useQuery({
    queryKey: reportKeys.sales({
      startDate: range.startDate,
      endDate: range.endDate,
      storeId: drillStoreId,
    }),
    queryFn: () =>
      reportApi.sales({
        startDate: range.startDate,
        endDate: range.endDate,
        ...(drillStoreId ? { storeId: drillStoreId } : {}),
      }),
    enabled,
    staleTime: 60_000,
  });

  // 环比只在总部视角取：一次「上一区间」请求就覆盖全部门店的环比，不按店发 N 个请求
  const prevQuery = useQuery({
    queryKey: reportKeys.sales({
      startDate: prevRange.startDate,
      endDate: prevRange.endDate,
      storeId: drillStoreId,
    }),
    queryFn: () =>
      reportApi.sales({
        startDate: prevRange.startDate,
        endDate: prevRange.endDate,
        ...(drillStoreId ? { storeId: drillStoreId } : {}),
      }),
    enabled: enabled && headquarters,
    staleTime: 5 * 60_000,
  });

  const report = query.data ?? null;
  const summary = report?.summary;
  const prevSummary = prevQuery.data?.summary ?? null;
  const errorMessage = query.isError ? readableError(query.error, "经营数据加载失败") : null;

  const prevByStore = useMemo(() => {
    const map = new Map<string, number>();
    for (const store of prevQuery.data?.byStore ?? []) map.set(store.storeId, store.netAmount);
    return map;
  }, [prevQuery.data?.byStore]);

  const stores = useMemo(() => report?.byStore ?? [], [report?.byStore]);
  const sortedStores = useMemo(() => sortStores(stores, sortKey), [stores, sortKey]);
  const multiStore = stores.length > 1;
  const drilledName = drillStoreId
    ? (stores.find((store) => store.storeId === drillStoreId)?.storeName ?? "本店")
    : null;
  const refreshing = query.isRefetching || prevQuery.isRefetching;
  const refetchReport = query.refetch;
  const refetchPrev = prevQuery.refetch;
  const syncReport = useCallback(() => {
    void refetchReport();
    if (headquarters) void refetchPrev();
  }, [headquarters, refetchPrev, refetchReport]);
  useRefreshOnFocus(syncReport, enabled);

  if (!allowed) {
    return (
      <ScreenScroll bottomInset={embedded ? 112 : 24}>
        <ScreenHeader
          title="经营数据"
          description="销售与客单概览"
          showBack={!embedded}
          className={embedded ? "pt-1 pb-2" : undefined}
        />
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

  return (
    <ScreenScroll
      bottomInset={embedded ? 112 : 32}
      refreshControl={appRefreshControl(refreshing, syncReport)}
    >
      {/* 头部：Tab 页不写与底栏重复的大标题，把空间留给结论区；进单店时用面包屑代替标题 */}
      {embedded && headquarters ? (
        <View className="px-4 pb-2 pt-1">
          {drillStoreId ? (
            <View className="flex-row items-center gap-2">
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="返回全部门店"
                hitSlop={8}
                onPress={() => setDrillStoreId(null)}
                className="border-border bg-card active:bg-accent h-8 flex-row items-center gap-0.5 rounded-full border pl-1 pr-2.5"
              >
                <Icon as={ChevronLeft} size={14} className="text-foreground" />
                <Text className="text-foreground text-[12px] font-medium">全部门店</Text>
              </Pressable>
              <Text className="text-foreground flex-1 text-[15px] font-bold" numberOfLines={1}>
                {drilledName}
              </Text>
            </View>
          ) : (
            <View className="flex-row items-baseline gap-2">
              <Text className="text-foreground text-[18px] font-bold">经营数据</Text>
              <Text className="text-muted-foreground ml-auto text-[11px]">
                {multiStore ? `${stores.length} 家门店` : "本店"} · {rangeText(range)}
              </Text>
            </View>
          )}
        </View>
      ) : (
        <ScreenHeader
          title="经营数据"
          description={multiStore ? "跨店汇总 · 由数据范围决定" : "本店销售与客单概览"}
          showBack={!embedded}
        />
      )}

      <RangePills value={rangeKey} onChange={setRangeKey} className="mb-2.5 px-4" />

      {/* 总部两层：全部门店（合计） / 按门店（逐店）。单店钻取时不出现，避免层级打架 */}
      {headquarters && !drillStoreId ? (
        <Segmented
          className="mx-4 mb-3"
          value={view}
          onChange={setView}
          options={[
            { key: "ALL", label: "全部门店" },
            { key: "STORES", label: "按门店", badge: stores.length || undefined },
          ]}
        />
      ) : null}

      {query.isLoading ? <LoadingState label="正在汇总销售数据…" /> : null}

      {errorMessage ? (
        <View className="px-4">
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
        <View className="px-4">
          <Text className="text-muted-foreground mb-2 text-[11px]">
            {rangeText(range)} · 共 {daysBetween(range)} 天
            {headquarters ? " · 环比上一同等区间" : ""}
          </Text>

          <View className="bg-primary rounded-3xl p-5">
            <View className="flex-row items-center gap-1.5">
              <Icon as={Wallet} size={13} className="text-primary-foreground/80" />
              <Text className="text-primary-foreground/80 text-[12px]">
                {drillStoreId ? "本店净销售额" : "净销售额"}
              </Text>
              {headquarters ? (
                <DeltaBadge
                  className="ml-1"
                  onDark
                  current={summary.netAmount}
                  previous={prevSummary ? prevSummary.netAmount : null}
                />
              ) : null}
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

          {/* 退款/折扣：净额与流水对不上时的解释项 */}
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

          {/* 总部 · 全部门店：门店排行 Top 5，点进单店 */}
          {headquarters && !drillStoreId && view === "ALL" && multiStore ? (
            <View className="border-border/70 bg-card mt-3 rounded-3xl border p-4">
              <View className="flex-row items-center gap-1.5">
                <Icon as={Store} size={14} className="text-muted-foreground" />
                <Text className="text-foreground text-[15px] font-semibold">门店排行</Text>
                <Text className="text-muted-foreground ml-auto text-[11px]">按净销售额</Text>
              </View>
              <View className="mt-3 gap-2.5">
                {sortedStores.slice(0, 5).map((store) => {
                  const share = shareOf(store.netAmount, summary.netAmount);
                  return (
                    <Pressable
                      key={store.storeId}
                      accessibilityRole="button"
                      accessibilityLabel={`查看 ${store.storeName} 的明细`}
                      onPress={() => setDrillStoreId(store.storeId)}
                      className="active:opacity-70"
                    >
                      <View className="flex-row items-center justify-between">
                        <Text
                          className="text-foreground flex-1 text-[13px] font-medium"
                          numberOfLines={1}
                        >
                          {store.storeName}
                        </Text>
                        <View className="flex-row items-center gap-1.5">
                          <DeltaBadge
                            current={store.netAmount}
                            previous={prevByStore.get(store.storeId) ?? null}
                          />
                          <Text className="text-foreground text-[13px] font-semibold tabular-nums">
                            ¥{amount(store.netAmount)}
                          </Text>
                          <Icon as={ChevronRight} size={13} className="text-muted-foreground" />
                        </View>
                      </View>
                      <View className="bg-muted mt-1.5 h-1.5 overflow-hidden rounded-full">
                        <View
                          className="bg-primary h-full rounded-full"
                          style={{ width: `${Math.max(2, Math.round(share * 100))}%` }}
                        />
                      </View>
                      <Text className="text-muted-foreground mt-1 text-[11px]">
                        {store.orderCount} 单 · 流水 {compactAmount(store.totalAmount)} · 退款{" "}
                        {compactAmount(store.refundAmount)} · 折扣{" "}
                        {compactAmount(store.discountAmount)}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              {stores.length > 5 ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="查看全部门店"
                  onPress={() => setView("STORES")}
                  className="border-border/70 active:bg-accent mt-3 flex-row items-center justify-center gap-0.5 rounded-2xl border py-2"
                >
                  <Text className="text-primary text-[12px] font-semibold">
                    查看全部 {stores.length} 家门店
                  </Text>
                  <Icon as={ChevronRight} size={13} className="text-primary" />
                </Pressable>
              ) : null}
            </View>
          ) : null}

          {/* 总部 · 按门店：一家一张卡 + 排序 */}
          {headquarters && !drillStoreId && view === "STORES" ? (
            <View className="mt-3">
              <View className="mb-2 flex-row items-center gap-2">
                <Text className="text-foreground text-[15px] font-semibold">按门店</Text>
                <Text className="text-muted-foreground text-[11px]">{stores.length} 家</Text>
                <View className="ml-auto flex-row gap-1.5">
                  {STORE_SORT_OPTIONS.map((option) => {
                    const active = option.key === sortKey;
                    return (
                      <Pressable
                        key={option.key}
                        accessibilityRole="button"
                        accessibilityState={{ selected: active }}
                        accessibilityLabel={`按${option.label}排序`}
                        onPress={() => setSortKey(option.key)}
                        className={cn(
                          "rounded-full px-2.5 py-1",
                          active ? "bg-primary/12" : "bg-muted",
                        )}
                      >
                        <Text
                          className={cn(
                            "text-[11px] font-medium",
                            active ? "text-primary" : "text-muted-foreground",
                          )}
                        >
                          {option.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              <View className="gap-2.5">
                {sortedStores.map((store, index) => (
                  <StoreRankCard
                    key={store.storeId}
                    rank={index + 1}
                    store={store}
                    totalNet={summary.netAmount}
                    previousNet={prevByStore.get(store.storeId) ?? null}
                    onPress={() => setDrillStoreId(store.storeId)}
                  />
                ))}
              </View>

              {/* 合计行：让人一眼确认「这些店加起来 = 上面那个大数字」 */}
              <View className="border-border/70 bg-card mt-3 rounded-2xl border px-4 py-3">
                <View className="flex-row items-center justify-between">
                  <Text className="text-muted-foreground text-[12px]">全部合计</Text>
                  <Text className="text-foreground text-[13px] font-semibold tabular-nums">
                    ¥{amount(summary.netAmount)} · {summary.orderCount} 单
                  </Text>
                </View>
                <Text className="text-muted-foreground mt-1 text-[11px]">
                  按数据范围汇总（组织子树内门店）；区间内没有营业的门店也会列出
                </Text>
              </View>
            </View>
          ) : null}

          {/* 商品排行：只给前 8，一屏看完，完整榜在管理端 */}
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
        </View>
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
