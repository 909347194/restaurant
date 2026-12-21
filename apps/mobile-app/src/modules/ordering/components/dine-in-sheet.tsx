import { useMemo, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Armchair, Users, X } from "lucide-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { sheetFrameStyle, useResponsive } from "@/src/core/ui/responsive";
import type { DiningTable, TableSession, TableSessionEntryTicket } from "@restaurant/shared";

import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { InlineError } from "@/src/core/ui/inline-error";
import { LoadingState } from "@/src/core/ui/loading";
import { posApi, posKeys } from "@/src/modules/pos/api";
import { readableError } from "@/src/modules/pos/lib/format";

export interface DineInSheetProps {
  storeId: string;
  onClose: () => void;
  /** 换票成功：交给父级拼 WebView 地址（父级做同源校验后打开） */
  onTicket: (ticket: TableSessionEntryTicket) => void;
}

/** 桌位三种情形：可直接点单（用餐中）、空闲可开台、待清台（要先清台） */
type TableState = "OPEN" | "IDLE" | "TO_CLEAR";

const STATE_TEXT: Record<TableState, string> = {
  OPEN: "用餐中 · 可加菜",
  IDLE: "空闲 · 开台后点单",
  TO_CLEAR: "待清台 · 需先清台",
};

const STATE_CARD: Record<TableState, string> = {
  OPEN: "border-primary/40 bg-primary/5",
  IDLE: "border-border/70 bg-card",
  TO_CLEAR: "border-warning/40 bg-warning/10",
};

const STATE_DOT: Record<TableState, string> = {
  OPEN: "#089151",
  IDLE: "#B8BFC9",
  TO_CLEAR: "#C76005",
};

/**
 * 堂食代客点单：选桌 → 换票 → 进顾客同一套点单界面。
 *
 * 业务前提（用户 2026-12-21 明确）：顾客能自己扫就自己扫（小程序/web 自助点单）；
 * App 点单只在「顾客不想自己点、让服务员代点」时使用，所以这里必须由服务员**指定桌台**，
 * 而不是像顾客那样靠桌码定位。
 *
 * 三种桌态的处理：
 * - 用餐中（OPEN 会话）：直接换票进入本桌，代客点单就是加菜（同一会话新一轮订单，出「加菜」标记）；
 * - 空闲：先开台（默认 2 人，可改）再换票——不额外要求服务员先去收银台开台；
 * - 待清台（SETTLED）：不允许直接点单，提示先清台（清台在「门店」Tab 的桌卡里做）。
 * 停用桌不展示：停用桌本就不该有生意。
 */
export function DineInSheet({ storeId, onClose, onTicket }: DineInSheetProps) {
  const insets = useSafeAreaInsets();
  const { isWide } = useResponsive();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [partySize, setPartySize] = useState(2);
  const [error, setError] = useState<string | null>(null);

  // 桌态静默自动更新：每 10 秒在后台刷一次（弹层卸载即停，App 退后台时 react-query 自动暂停），
  // 不摆「刷新」按钮让服务员分心——看到的就是当下桌态，选桌期间桌被开台/结账也会自己跟上
  const AUTO_REFRESH_MS = 10_000;
  const tablesQuery = useQuery({
    queryKey: posKeys.tables(storeId),
    queryFn: () => posApi.tables(storeId),
    staleTime: 30_000,
    refetchInterval: AUTO_REFRESH_MS,
  });

  const sessionsQuery = useQuery({
    queryKey: posKeys.sessions(storeId),
    queryFn: () => posApi.sessions({ storeId }),
    staleTime: 10_000,
    refetchInterval: AUTO_REFRESH_MS,
  });

  const rows = useMemo(() => {
    const tables = (tablesQuery.data ?? []).filter(
      (table: DiningTable) => table.status === "ENABLED",
    );
    const byTable = new Map<string, TableSession>();
    for (const session of sessionsQuery.data ?? []) {
      if (session.status === "OPEN" || session.status === "SETTLED") {
        byTable.set(session.tableId, session);
      }
    }
    return tables.map((table) => {
      const session = byTable.get(table.id);
      const state: TableState = !session
        ? "IDLE"
        : session.status === "SETTLED"
          ? "TO_CLEAR"
          : "OPEN";
      return { table, session, state };
    });
  }, [tablesQuery.data, sessionsQuery.data]);

  const selected = rows.find((row) => row.table.id === selectedId) ?? null;

  /** 换票（张桌已 OPEN）或 先开台再换票（空闲桌）——一条按钮两种语义，提示语区分清楚 */
  const startMutation = useMutation({
    mutationFn: async (row: { table: DiningTable; session?: TableSession; state: TableState }) => {
      let sessionId = row.session?.id;
      if (row.state === "IDLE" || !sessionId) {
        const created = await posApi.createSession({ tableId: row.table.id, partySize });
        sessionId = created.id;
      }
      return posApi.entryTicket(sessionId);
    },
    onSuccess: (ticket) => {
      setError(null);
      onTicket(ticket);
    },
    onError: (err) => setError(readableError(err, "换票失败，请重试")),
  });

  const loading = tablesQuery.isLoading || sessionsQuery.isLoading;
  // 静默轮询出错时不把已经拿到的桌台列表换成错误页；只有「一份数据都没有 + 报错」才算加载失败
  const loadError =
    (tablesQuery.data === undefined ? tablesQuery.error : null) ??
    (sessionsQuery.data === undefined ? sessionsQuery.error : null);
  const pending = startMutation.isPending;
  const retry = () => {
    setError(null);
    void Promise.all([tablesQuery.refetch(), sessionsQuery.refetch()]);
  };

  const submit = () => {
    if (!selected) return;
    if (selected.state === "TO_CLEAR") {
      setError("这桌已结账待清台：请先到「门店」页清台，或换一张桌。");
      return;
    }
    setError(null);
    startMutation.mutate(selected);
  };

  return (
    <View className="absolute inset-0 z-20 justify-end">
      <Pressable
        className="absolute inset-0 bg-black/40"
        accessibilityLabel="关闭选桌"
        onPress={pending ? undefined : onClose}
      />

      <View
        className="bg-card rounded-t-3xl px-5 pt-5"
        style={[
          // 底部动作行（刷新桌态 / 开台并点单）离屏幕底边留够呼吸位：安全区（≥16）+ 12；
          // Tab 页里进入选桌时底栏会被隐藏（见 tab-bar-visibility.ts），这里按自身安全区贴底即可
          { paddingBottom: Math.max(insets.bottom, 16) + 12, maxHeight: "86%" },
          sheetFrameStyle(isWide, insets.bottom),
        ]}
      >
        <View className="flex-row items-start justify-between">
          <View className="flex-1 pr-3">
            <Text className="text-foreground text-[17px] font-bold">堂食点单 · 选桌</Text>
            <Text className="text-muted-foreground mt-1 text-[12px] leading-4">
              选一张桌进入点单；用餐中的桌进去就是加菜。桌态自动更新。
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="关闭选桌"
            disabled={pending}
            onPress={onClose}
            className="bg-muted h-9 w-9 items-center justify-center rounded-full active:opacity-80"
          >
            <Icon as={X} size={18} className="text-foreground" />
          </Pressable>
        </View>

        {loading ? (
          <View className="py-10">
            <LoadingState label="正在读取本店桌台…" />
          </View>
        ) : loadError ? (
          <View className="gap-3 py-6">
            <InlineError message={readableError(loadError, "桌台加载失败")} />
            <Button variant="outline" onPress={retry}>
              <Text>重试</Text>
            </Button>
          </View>
        ) : rows.length === 0 ? (
          <Text className="text-muted-foreground py-8 text-center text-[13px]">
            本店还没有启用的桌台，请先在管理端维护桌台档案。
          </Text>
        ) : (
          <ScrollView
            className="mt-4"
            style={{ maxHeight: 300 }}
            contentContainerStyle={{ paddingBottom: 4 }}
            showsVerticalScrollIndicator={false}
          >
            <View className="gap-2.5">
              {rows.map((row) => {
                const active = row.table.id === selectedId;
                return (
                  <Pressable
                    key={row.table.id}
                    accessibilityRole="button"
                    accessibilityLabel={`${row.table.name} 桌`}
                    accessibilityState={{ selected: active }}
                    disabled={pending}
                    onPress={() => {
                      setSelectedId(row.table.id);
                      setError(null);
                    }}
                    className={`flex-row items-center gap-3 rounded-2xl border p-3.5 active:opacity-85 ${
                      active ? "border-primary bg-primary/10" : STATE_CARD[row.state]
                    }`}
                  >
                    <View className="bg-background h-10 w-10 items-center justify-center rounded-xl">
                      <Icon as={Armchair} size={18} className="text-foreground" />
                    </View>
                    <View className="flex-1">
                      <Text className="text-foreground text-[15px] font-semibold">
                        {row.table.name}
                        {row.table.zone ? ` · ${row.table.zone}` : ""}
                      </Text>
                      <View className="mt-0.5 flex-row items-center gap-1.5">
                        <View
                          style={{ backgroundColor: STATE_DOT[row.state] }}
                          className="h-1.5 w-1.5 rounded-full"
                        />
                        <Text className="text-muted-foreground text-[12px]">
                          {STATE_TEXT[row.state]}
                          {row.session ? ` · ${row.session.partySize} 人` : ""}
                        </Text>
                      </View>
                    </View>
                    {row.table.capacity ? (
                      <View className="flex-row items-center gap-1">
                        <Icon as={Users} size={13} className="text-muted-foreground" />
                        <Text className="text-muted-foreground text-[12px]">
                          {row.table.capacity}
                        </Text>
                      </View>
                    ) : null}
                  </Pressable>
                );
              })}
            </View>
          </ScrollView>
        )}

        {/* 空闲桌要同时开台：人数只在「待开台」时才有意义 */}
        {selected?.state === "IDLE" ? (
          <View className="border-border/70 bg-background mt-3 rounded-2xl border px-4 py-3">
            <Text className="text-foreground text-[13px] font-semibold">开台人数</Text>
            <View className="mt-2 flex-row flex-wrap gap-2">
              {[1, 2, 3, 4, 5, 6, 8, 10].map((size) => (
                <Pressable
                  key={size}
                  accessibilityRole="button"
                  accessibilityLabel={`${size} 人`}
                  accessibilityState={{ selected: partySize === size }}
                  disabled={pending}
                  onPress={() => setPartySize(size)}
                  className={`h-9 min-w-[44px] items-center justify-center rounded-full px-3 active:opacity-85 ${
                    partySize === size ? "bg-primary" : "bg-muted"
                  }`}
                >
                  <Text
                    className={`text-[13px] font-semibold ${
                      partySize === size ? "text-primary-foreground" : "text-foreground"
                    }`}
                  >
                    {size}
                  </Text>
                </Pressable>
              ))}
            </View>
          </View>
        ) : null}

        {error ? <InlineError message={error} /> : null}

        {/* 底部只留一个主按钮：桌态已在后台静默刷新（见上面的 refetchInterval），不再摆「刷新」按钮 */}
        <View className="mt-4 flex-row items-center gap-3">
          <Button className="flex-1" onPress={submit} disabled={!selected || pending}>
            <Text>
              {pending
                ? "正在换票…"
                : selected?.state === "IDLE"
                  ? `开台 ${partySize} 人并点单`
                  : selected?.state === "OPEN"
                    ? "进入本桌加菜"
                    : "开始代客点单"}
            </Text>
          </Button>
        </View>
      </View>
    </View>
  );
}
