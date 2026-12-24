import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ScrollView, View } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { DEFAULT_KDS_CONFIG, SOCKET_EVENTS, type KdsConfig } from "@restaurant/shared";
import {
  KDS_SERVICE_STATE_LABELS,
  formatWaitMinutes,
  groupTicketsByTable,
  orderGroups,
  type KdsTableGroup,
} from "@restaurant/kds/domain";

import { Text } from "@/components/ui/text";
import { useRealtimeStatus } from "@/src/core/realtime/use-realtime-status";
import { useStaffSocketEvents } from "@/src/core/realtime/use-staff-socket-events";
import { InlineError } from "@/src/core/ui/inline-error";
import { LoadingState } from "@/src/core/ui/loading";
import { appRefreshControl } from "@/src/core/ui/refresh-control";
import { kdsApi, kdsKeys } from "../api";

/** 后厨看板关心的门店事件：工单新增/变更与门店展示配置变更 */
const KDS_LIVE_EVENTS = [
  SOCKET_EVENTS.KDS_TICKET_NEW,
  SOCKET_EVENTS.KDS_TICKET_CHANGED,
  SOCKET_EVENTS.KDS_CONFIG_CHANGED,
] as const;

/** 工单等待时长每 15 秒重算一次（与 KDS 大屏同口径，不跑秒） */
const NOW_TICK_MS = 15_000;
const CONNECTED_FALLBACK_MS = 60_000;
const DISCONNECTED_FALLBACK_MS = 15_000;
const LIVE_SYNC_DEBOUNCE_MS = 300;

/** 「外带 0006」拆成主标题 + 副号；桌号原样展示 */
function splitGroupLabel(label: string): { main: string; sub: string } {
  const matched = label.match(/^外带\s+(\S+)$/);
  return matched ? { main: "外带", sub: matched[1]! } : { main: label, sub: "" };
}

function GroupCard({
  group,
  showWaitTime,
}: {
  group: KdsTableGroup;
  showWaitTime: boolean;
}) {
  const { main, sub } = splitGroupLabel(group.label);
  return (
    <View className="bg-card border-border/70 mb-3 rounded-2xl border p-4">
      <View className="flex-row items-center justify-between gap-3">
        <View className="min-w-0 flex-1 flex-row items-center gap-2">
          <Text
            className="text-foreground shrink text-[20px] font-bold tracking-tight"
            numberOfLines={1}
          >
            {main}
          </Text>
          {sub ? (
            <Text className="text-muted-foreground text-[13px] font-semibold">{sub}</Text>
          ) : null}
          {group.partySize ? (
            <Text className="text-muted-foreground shrink-0 text-[12px] font-medium">
              {group.partySize} 人
            </Text>
          ) : null}
          <View
            className={
              group.serviceState === "SERVING"
                ? "border-primary/35 bg-primary/10 shrink-0 rounded-md border px-1.5 py-0.5"
                : "border-warning/35 bg-warning/10 shrink-0 rounded-md border px-1.5 py-0.5"
            }
          >
            <Text
              className={
                group.serviceState === "SERVING"
                  ? "text-primary text-[10px] font-semibold"
                  : "text-warning text-[10px] font-semibold"
              }
            >
              {KDS_SERVICE_STATE_LABELS[group.serviceState]}
            </Text>
          </View>
          {group.hasUnpaid ? (
            <View className="border-warning/40 bg-warning/10 shrink-0 rounded-md border px-1.5 py-0.5">
              <Text className="text-warning text-[10px] font-semibold">未结账</Text>
            </View>
          ) : null}
        </View>
        {showWaitTime ? (
          <Text className="text-muted-foreground shrink-0 text-[12px]">
            已等 {formatWaitMinutes(group.waitMinutes)}
          </Text>
        ) : null}
      </View>

      <View className="mt-2">
        {group.dishes.map((dish, index) => (
          <View
            key={dish.key}
            className={
              index > 0
                ? "border-border/60 flex-row items-start justify-between gap-3 border-t py-2"
                : "flex-row items-start justify-between gap-3 py-2"
            }
          >
            <View className="min-w-0 flex-1 flex-row flex-wrap items-baseline gap-x-2 gap-y-1">
              <Text
                className={
                  dish.served
                    ? "text-muted-foreground text-[16px] font-semibold line-through"
                    : "text-foreground text-[16px] font-semibold"
                }
              >
                {dish.goodsName}
              </Text>
              {dish.spec ? (
                <Text className="text-muted-foreground text-[12px]">{dish.spec}</Text>
              ) : null}
              {dish.remark ? (
                <Text className="text-warning bg-warning/10 rounded px-1.5 py-0.5 text-[11px] font-medium">
                  {dish.remark}
                </Text>
              ) : null}
            </View>
            <View className="shrink-0 flex-row items-center gap-1.5">
              {dish.added ? (
                <View className="border-warning/40 bg-warning/15 h-5 w-5 items-center justify-center rounded-md border">
                  <Text className="text-warning text-[10px] font-extrabold">加</Text>
                </View>
              ) : null}
              <Text
                className={
                  dish.served
                    ? "text-muted-foreground text-[15px] font-bold line-through"
                    : "text-warning text-[15px] font-bold"
                }
              >
                {dish.quantityText}
              </Text>
            </View>
          </View>
        ))}
      </View>

      {group.remarks.length > 0 ? (
        <View className="border-warning/50 bg-warning/5 mt-2 gap-1 rounded-xl border-l-4 px-3 py-2">
          {group.remarks.map((remark) => (
            <View key={remark.key} className="flex-row gap-2">
              <Text className="text-warning shrink-0 text-[11px] font-bold">整单</Text>
              <Text className="text-foreground min-w-0 flex-1 text-[13px] leading-5">
                {remark.text}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

/**
 * 门店页「后厨」列：本店待上工单看板（只读）。
 *
 * 设计取舍：
 * - 复用后端 /kds/tickets + /kds/config 与 @restaurant/kds/domain 的按桌聚合、排序、已上菜口径，
 *   与后厨大屏 / 收银台第二屏看到的是同一份事实，不另算一套；
 * - 不做 WebView 套壳：Web 管理端 KDS 需要后台登录态，App 无管理端 Cookie，且大屏横向轮播在手机上
 *   不如纵向桌卡实用；这里按手机形态把全部待上桌按配置顺序纵向铺开，滚动即可看全；
 * - 实时以 KDS 工单事件驱动（300ms 合并刷新），在线 60 秒兜底、断线 15 秒；重连立即补偿一次同步；
 * - 只读，不提供划单/出餐按钮——上菜仍由前厅在「现场」桌台详情里操作，避免两套写入口。
 */
export function StoreKdsScreen({ storeId }: { storeId: string | null }) {
  const queryClient = useQueryClient();
  const realtimeStatus = useRealtimeStatus();
  const [now, setNow] = useState(() => Date.now());
  const fallbackMs = realtimeStatus === "connected" ? CONNECTED_FALLBACK_MS : DISCONNECTED_FALLBACK_MS;

  const ticketsQuery = useQuery({
    queryKey: kdsKeys.tickets(storeId ?? "none"),
    queryFn: () => kdsApi.tickets(storeId as string),
    enabled: Boolean(storeId),
    staleTime: 10_000,
    refetchInterval: fallbackMs,
  });

  const configQuery = useQuery({
    queryKey: kdsKeys.config(storeId ?? "none"),
    queryFn: () => kdsApi.config(storeId as string),
    enabled: Boolean(storeId),
    staleTime: 5 * 60_000,
    refetchInterval: 5 * 60_000,
  });

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), NOW_TICK_MS);
    return () => clearInterval(timer);
  }, []);

  const liveSyncTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingLiveRef = useRef({ tickets: false, config: false });
  const handleLiveEvent = useCallback(
    (event: string, payload: unknown) => {
      const targetStoreId = (payload as { storeId?: string } | null)?.storeId;
      if (!storeId || (targetStoreId && targetStoreId !== storeId)) return;
      if (event === SOCKET_EVENTS.KDS_CONFIG_CHANGED) pendingLiveRef.current.config = true;
      else pendingLiveRef.current.tickets = true;
      if (liveSyncTimer.current) return;
      liveSyncTimer.current = setTimeout(() => {
        liveSyncTimer.current = null;
        const pending = pendingLiveRef.current;
        pendingLiveRef.current = { tickets: false, config: false };
        if (pending.tickets) {
          void queryClient.invalidateQueries({ queryKey: kdsKeys.tickets(storeId) });
        }
        if (pending.config) {
          void queryClient.invalidateQueries({ queryKey: kdsKeys.config(storeId) });
        }
      }, LIVE_SYNC_DEBOUNCE_MS);
    },
    [queryClient, storeId],
  );

  useEffect(
    () => () => {
      if (liveSyncTimer.current) clearTimeout(liveSyncTimer.current);
      liveSyncTimer.current = null;
    },
    [],
  );

  useStaffSocketEvents(KDS_LIVE_EVENTS, handleLiveEvent, Boolean(storeId));

  const resyncRef = useRef(() => {
    void queryClient.invalidateQueries({ queryKey: kdsKeys.tickets(storeId ?? "none") });
    void queryClient.invalidateQueries({ queryKey: kdsKeys.config(storeId ?? "none") });
  });
  useEffect(() => {
    resyncRef.current = () => {
      void queryClient.invalidateQueries({ queryKey: kdsKeys.tickets(storeId ?? "none") });
      void queryClient.invalidateQueries({ queryKey: kdsKeys.config(storeId ?? "none") });
    };
  }, [queryClient, storeId]);

  // 断线期间可能漏掉工单事件：重连成功立即补偿一次（首次建连交给查询首拉）
  const prevStatusRef = useRef(realtimeStatus);
  const everConnectedRef = useRef(realtimeStatus === "connected");
  useEffect(() => {
    const prev = prevStatusRef.current;
    prevStatusRef.current = realtimeStatus;
    if (realtimeStatus !== "connected") return;
    if (everConnectedRef.current && prev !== "connected") resyncRef.current();
    everConnectedRef.current = true;
  }, [realtimeStatus]);

  const config: KdsConfig = useMemo(
    () => ({ ...DEFAULT_KDS_CONFIG, ...(configQuery.data ?? {}) }),
    [configQuery.data],
  );

  const groups = useMemo(
    () => orderGroups(groupTicketsByTable(ticketsQuery.data ?? [], now), config.rotateOrder),
    [config.rotateOrder, now, ticketsQuery.data],
  );
  const pendingPortions = useMemo(
    () => groups.reduce((sum, group) => sum + group.portionCount, 0),
    [groups],
  );

  const refetchTickets = ticketsQuery.refetch;
  const refetchConfig = configQuery.refetch;
  const refreshAll = useCallback(() => {
    setNow(Date.now());
    void Promise.all([refetchTickets(), refetchConfig()]);
  }, [refetchConfig, refetchTickets]);

  if (!storeId) {
    return (
      <View className="flex-1 items-center justify-center px-6">
        <Text variant="muted">当前账号未绑定门店，看不到后厨看板</Text>
      </View>
    );
  }

  const loadError = ticketsQuery.error ?? configQuery.error;
  const initialLoading = ticketsQuery.isPending && !ticketsQuery.data;

  return (
    <ScrollView
      className="flex-1 bg-background"
      contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 112, paddingTop: 8 }}
      refreshControl={appRefreshControl(ticketsQuery.isRefetching, refreshAll)}
      showsVerticalScrollIndicator={false}
    >
      <View className="mb-2 flex-row items-center justify-between px-1">
        <View className="flex-row items-center gap-1.5">
          <View className="bg-primary h-1.5 w-1.5 rounded-full" />
          <Text className="text-muted-foreground text-[12px]">
            {groups.length > 0
              ? `待上 ${groups.length} 桌 · ${pendingPortions} 份`
              : "后厨待上工单"}
          </Text>
        </View>
        <Text className="text-muted-foreground text-[12px]">与后厨大屏同步</Text>
      </View>

      {loadError && !ticketsQuery.data ? (
        <InlineError message={loadError.message} className="mb-3 mt-0" />
      ) : null}
      {initialLoading ? <LoadingState label="加载后厨工单…" /> : null}
      {!initialLoading && !loadError && groups.length === 0 ? (
        <View className="border-border/70 bg-card mt-2 items-center justify-center rounded-2xl border px-6 py-14">
          <Text className="text-muted-foreground text-[13px]">暂无待上</Text>
          <Text className="text-muted-foreground/80 mt-1 text-[12px]">
            顾客下单或加菜后会立刻出现在这里
          </Text>
        </View>
      ) : null}
      {!initialLoading
        ? groups.map((group) => (
            <GroupCard key={group.key} group={group} showWaitTime={config.showWaitTime} />
          ))
        : null}
    </ScrollView>
  );
}
