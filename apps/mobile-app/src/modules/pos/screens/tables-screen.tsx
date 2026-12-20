import { useMemo, useState } from "react";
import { Alert, Pressable, RefreshControl, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { Armchair, Users } from "lucide-react-native";

import { Badge } from "@/components/ui/badge";
import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { InlineError } from "@/src/core/ui/inline-error";
import { LoadingState } from "@/src/core/ui/loading";
import { Screen, ScreenScroll } from "@/src/core/ui/screen";
import { ScreenHeader } from "@/src/core/ui/screen-header";
import { PendingFeature } from "@/src/core/ui/pending-feature";
import { featureState } from "@/src/core/features/availability";
import { useSessionStore } from "@/src/core/auth/session.store";
import { canUsePos } from "@/src/core/permissions/access";
import { formatMoney } from "@/src/shared/format/money";
import { posApi, posKeys } from "../api";

type Occupancy = "IDLE" | "OCCUPIED" | "TO_CLEAR";

const OCCUPANCY_TEXT: Record<Occupancy, string> = {
  IDLE: "空闲",
  OCCUPIED: "用餐中",
  TO_CLEAR: "待清台",
};

const OCCUPANCY_CLASS: Record<Occupancy, string> = {
  IDLE: "border-border bg-card",
  OCCUPIED: "border-primary/40 bg-primary/5",
  TO_CLEAR: "border-warning/40 bg-warning/10",
};

/**
 * 桌台与桌态（店内作业的第一屏）。
 *
 * 这一屏是**真数据**：只用两个只读接口（桌台档案 + 桌会话），不涉及任何写操作，
 * 因此可以在点单/结账界面还没实现时先上线——店员最常问的"哪桌空着、哪桌没结账"
 * 已经能回答。写操作（开台/代客点单/收款）留给后续里程碑，并在下方明确标注。
 *
 * 布局参考微信/京东的列表页：分区标题 + 卡片网格 + 状态色，单手可扫视。
 */
export function TablesScreen() {
  const user = useSessionStore((state) => state.user);
  const storeId = user?.storeId ?? null;
  const [refreshing, setRefreshing] = useState(false);

  const tablesQuery = useQuery({
    queryKey: posKeys.tables(storeId ?? "none"),
    queryFn: () => posApi.tables(storeId as string),
    enabled: Boolean(storeId) && canUsePos(user, "floor"),
    staleTime: 30_000,
  });

  const sessionsQuery = useQuery({
    queryKey: posKeys.sessions(storeId ?? "none"),
    queryFn: () => posApi.sessions({ storeId: storeId as string }),
    enabled: Boolean(storeId) && canUsePos(user, "floor"),
    staleTime: 10_000,
    refetchInterval: 30_000,
  });

  const zones = useMemo(() => {
    const tables = tablesQuery.data ?? [];
    const sessions = sessionsQuery.data ?? [];
    const byTable = new Map<string, (typeof sessions)[number]>();
    for (const session of sessions) {
      if (session.status === "OPEN" || session.status === "SETTLED") {
        byTable.set(session.tableId, session);
      }
    }

    const grouped = new Map<string, { id: string; name: string; capacity: number; session: (typeof sessions)[number] | undefined }[]>();
    for (const table of tables) {
      if (table.status !== "ENABLED") continue;
      const key = table.zone?.trim() || "未分区";
      const list = grouped.get(key) ?? [];
      list.push({
        id: table.id,
        name: table.name,
        capacity: table.capacity,
        session: byTable.get(table.id),
      });
      grouped.set(key, list);
    }
    return [...grouped.entries()].map(([zone, items]) => ({ zone, items }));
  }, [tablesQuery.data, sessionsQuery.data]);

  const occupancyOf = (session: { status: string } | undefined): Occupancy => {
    if (!session) return "IDLE";
    return session.status === "SETTLED" ? "TO_CLEAR" : "OCCUPIED";
  };

  if (!canUsePos(user, "floor")) {
    return (
      <Screen>
        <ScreenHeader title="桌台" />
        <ScreenScroll>
          <PendingFeature
            title="桌台"
            state={{
              label: "桌台",
              app: "pending",
              backend: "ready",
              note: "当前账号没有前厅作业权限（pos:floor:write），因此不展示桌态。若你需要代客点单，请联系店长开通前厅角色。",
            }}
          />
        </ScreenScroll>
      </Screen>
    );
  }

  const loadError = tablesQuery.error ?? sessionsQuery.error;

  return (
    <Screen>
      <ScreenHeader title="桌台" description={storeId ? "下拉刷新桌态" : "当前账号未绑定门店"} />
      <ScreenScroll
        bottomInset={48}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              void Promise.all([tablesQuery.refetch(), sessionsQuery.refetch()]).finally(() =>
                setRefreshing(false),
              );
            }}
          />
        }
      >
        {loadError ? <InlineError message={loadError.message} /> : null}

        {tablesQuery.isLoading ? <LoadingState label="正在读取桌台…" /> : null}

        {!tablesQuery.isLoading && zones.length === 0 ? (
          <View className="border-border mt-6 items-center gap-2 rounded-2xl border border-dashed p-8">
            <Icon as={Armchair} size={24} className="text-muted-foreground" />
            <Text variant="muted">本店还没有启用的桌台，请先在管理端配置桌台档案</Text>
          </View>
        ) : null}

        {zones.map(({ zone, items }) => (
          <View key={zone} className="mt-5">
            <View className="mb-2 ml-1 flex-row items-center gap-2">
              <View className="bg-primary h-3.5 w-1 rounded-full" />
              <Text className="text-foreground text-[13px] font-semibold">{zone}</Text>
            </View>
            <View className="flex-row flex-wrap justify-between gap-y-3">
              {items.map((item) => {
                const occupancy = occupancyOf(item.session);
                return (
                  <Pressable
                    key={item.id}
                    accessibilityRole="button"
                    onPress={() =>
                      Alert.alert(
                        `${item.name} · ${OCCUPANCY_TEXT[occupancy]}`,
                        occupancy === "IDLE"
                          ? "代客点单界面在下一里程碑接入（接口已就绪：POST /table-sessions、POST /orders）。"
                          : `未收：${formatMoney(item.session?.unpaidAmount ?? 0)}\n移动结账在下一里程碑接入（需经理 PIN 复核）。`,
                      )
                    }
                    className={`w-[48.5%] rounded-2xl border p-3.5 ${OCCUPANCY_CLASS[occupancy]}`}
                  >
                    <View className="flex-row items-center justify-between">
                      <Text className="text-base font-semibold">{item.name}</Text>
                      <Badge variant={occupancy === "IDLE" ? "outline" : "secondary"} className="px-2 py-0">
                        <Text className="text-[10px]">{OCCUPANCY_TEXT[occupancy]}</Text>
                      </Badge>
                    </View>

                    <View className="mt-2 flex-row items-center gap-1.5">
                      <Icon as={Users} size={13} className="text-muted-foreground" />
                      <Text variant="muted" className="text-xs">
                        {item.session ? `${item.session.partySize} 人` : `${item.capacity} 座`}
                      </Text>
                    </View>

                    {item.session ? (
                      <Text className="mt-1.5 text-xs">
                        {item.session.unpaidAmount > 0
                          ? `未收 ${formatMoney(item.session.unpaidAmount)}`
                          : `已收 ${formatMoney(item.session.paidAmount)}`}
                      </Text>
                    ) : (
                      <Text variant="muted" className="mt-1.5 text-xs">
                        未开台
                      </Text>
                    )}
                  </Pressable>
                );
              })}
            </View>
          </View>
        ))}

        <View className="mt-6">
          <PendingFeature title="代客点单与移动结账" state={featureState("posOrdering")} className="mt-0" />
        </View>
      </ScreenScroll>
    </Screen>
  );
}
