import { useCallback, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { ChevronRight, Package, ScanLine, ShieldCheck, UtensilsCrossed } from "lucide-react-native";
import type { TableSessionEntryTicket } from "@restaurant/shared";

import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { useSessionStore } from "@/src/core/auth/session.store";
import { env } from "@/src/core/config/env";
import { featureState } from "@/src/core/features/availability";
import { PendingFeature } from "@/src/core/ui/pending-feature";
import { Screen } from "@/src/core/ui/screen";
import { ScreenHeader } from "@/src/core/ui/screen-header";
import { useStoreName } from "@/src/modules/profile/api";
import { DineInSheet } from "../components/dine-in-sheet";
import { OrderingWebView } from "../components/ordering-webview";
import { QrScanner } from "../components/qr-scanner";
import { buildStaffEntryUrl, resolveOrderingUrl } from "../lib/scan-payload";

type OrderingStage =
  | { kind: "idle" }
  | { kind: "scanning" }
  | { kind: "dineIn" }
  | { kind: "ordering"; url: string; context: OrderingContext };

/** 进入点单的方式：决定头部提示语，不影响 H5 内部（都是同一套顾客界面） */
type OrderingContext =
  { mode: "selfScan" } | { mode: "staffDineIn"; tableName: string; operatorEntry: boolean };

/** 点单 Tab 首屏的两个入口：堂食（选桌进顾客同一界面）/ 打包外带（无桌会话） */
type EntryKey = "dineIn" | "takeout";

const ENTRY_CARDS: readonly {
  key: EntryKey;
  title: string;
  description: string;
  icon: typeof UtensilsCrossed;
  feature: "posDineInEntry" | "posTakeoutEntry";
}[] = [
  {
    key: "dineIn",
    title: "堂食点单",
    description: "店内用餐 · 选桌后进入顾客同一套点单界面",
    icon: UtensilsCrossed,
    feature: "posDineInEntry",
  },
  {
    key: "takeout",
    title: "打包外带",
    description: "打包带走 · 无需选桌，下单后直接进后厨",
    icon: Package,
    feature: "posTakeoutEntry",
  },
];

/**
 * 点单 Tab：员工代客点单入口（所属门店默认就是当前员工所在门店）。
 *
 * 版式（用户 2026-12-21 定稿）：顶部一行「店名 + 右上角扫码圆钮」（不再放大标题/头图），
 * 正文两张主卡片「堂食点单 / 打包外带」——一眼两选。
 *
 * 业务时机（用户 2026-12-21 明确）：顾客能自己点就自己点（小程序 / H5 自助）；
 * **只有顾客让服务员代点时才用 App 点单**。所以堂食入口是「选一张桌」而不是扫码——
 * 服务员面对的是一张具体的桌，而不是顾客手里的二维码。
 *
 * 实现边界：App 侧仍然只做「壳与入口」，不自造一套原生点单 UI。
 * 代客点单的链路是：员工令牌 → `POST /table-sessions/:id/entry-ticket` 换一次性 ticket（120 秒）
 * → WebView 打开 H5 `/entry?ticket=…` → H5 换成顾客凭证后进同一套菜单/购物车/下单界面。
 * 员工令牌（可收银、可退菜）永远不进 WebView，WebView 里只有 4 小时的顾客级凭证。
 * 打包外带（无桌会话的 H5 外带模式）接口尚未上线，卡片如实展示「待接入」。
 */
export function OrderingScreen({ embedded = false }: { embedded?: boolean } = {}) {
  const user = useSessionStore((state) => state.user);
  const storeId = user?.storeId ?? null;
  const storeName = useStoreName(storeId);

  const [stage, setStage] = useState<OrderingStage>({ kind: "idle" });
  const [scanError, setScanError] = useState<string | null>(null);
  const [pendingEntry, setPendingEntry] = useState<EntryKey | null>(null);

  const openScanner = useCallback(() => {
    setScanError(null);
    setPendingEntry(null);
    setStage({ kind: "scanning" });
  }, []);

  const closeScanner = useCallback(() => {
    setScanError(null);
    setStage({ kind: "idle" });
  }, []);

  const handleScanned = useCallback((raw: string) => {
    const result = resolveOrderingUrl(raw, env.consumerAppUrl);
    if (!result.ok) {
      // 不合法（格式不对 / 非同源）：留在取景页并显示原因，可继续扫下一张
      setScanError(result.reason);
      return;
    }
    setScanError(null);
    setStage({ kind: "ordering", url: result.url, context: { mode: "selfScan" } });
  }, []);

  /** 换票到手：拼 H5 地址 → 同源校验 → 打开 WebView（entryPath 由后端给，App 不解析 H5 路由） */
  const handleEntryTicket = useCallback((ticket: TableSessionEntryTicket) => {
    const target = buildStaffEntryUrl(env.consumerAppUrl, ticket.entryPath);
    if (!target.ok) {
      setScanError(target.reason);
      setStage({ kind: "idle" });
      return;
    }
    setScanError(null);
    setStage({
      kind: "ordering",
      url: target.url,
      context: { mode: "staffDineIn", tableName: ticket.tableName, operatorEntry: true },
    });
  }, []);

  if (stage.kind === "scanning") {
    return <QrScanner errorMessage={scanError} onScanned={handleScanned} onCancel={closeScanner} />;
  }

  if (stage.kind === "dineIn") {
    if (!storeId) {
      // 没有所属门店的员工（如总部账号）用不了代客点单：明确说清楚，不藏入口也不假装能用
      return (
        <Screen>
          <ScreenHeader title="堂食点单" showBack={!embedded} description="需要所属门店" />
          <View className="px-5 pt-6">
            <Text variant="muted" className="text-sm leading-6">
              你的账号没有绑定门店，无法代客点单。请让店长在「员工」里为你指定门店。
            </Text>
          </View>
        </Screen>
      );
    }
    return (
      <Screen>
        <ScreenHeader
          title="堂食点单"
          showBack={!embedded}
          description="选桌 · 服务员代客点单"
          right={
            <Button variant="outline" size="sm" onPress={openScanner}>
              <Icon as={ScanLine} size={16} className="text-foreground" />
              <Text>扫码</Text>
            </Button>
          }
        />
        <View className="flex-1">
          <DineInSheet
            storeId={storeId}
            onClose={() => setStage({ kind: "idle" })}
            onTicket={handleEntryTicket}
          />
        </View>
      </Screen>
    );
  }

  if (stage.kind === "ordering") {
    return (
      <Screen>
        <ScreenHeader
          title={
            stage.context.mode === "staffDineIn"
              ? `${stage.context.tableName} · 代客点单`
              : "顾客点单"
          }
          showBack={!embedded}
          description={
            stage.context.mode === "staffDineIn"
              ? "服务员代点 · 顾客同一套点单界面"
              : "顾客视角 · 由门店点单页承载"
          }
          right={
            <Button variant="outline" size="sm" onPress={openScanner}>
              <Icon as={ScanLine} size={16} className="text-foreground" />
              <Text>重新扫码</Text>
            </Button>
          }
        />
        <OrderingWebView url={stage.url} onRescan={openScanner} />
      </Screen>
    );
  }

  const pendingCard = ENTRY_CARDS.find((card) => card.key === pendingEntry) ?? null;

  return (
    <Screen edges={["top", "left", "right"]} className="bg-background">
      <ScrollView
        className="flex-1 bg-background"
        contentContainerStyle={{ paddingBottom: embedded ? 112 : 32 }}
        showsVerticalScrollIndicator={false}
      >
        {/* 顶部一行：所属门店 + 右上角扫码（页面名底栏已有，不重复占行） */}
        <View className="flex-row items-center justify-between px-5 pb-3 pt-2">
          <View className="flex-1 pr-3">
            <Text
              className="text-foreground text-[22px] font-bold tracking-tight"
              numberOfLines={1}
            >
              {storeName}
            </Text>
            <View className="mt-1 flex-row items-center gap-1.5">
              <View className="bg-primary h-1.5 w-1.5 rounded-full" />
              <Text className="text-muted-foreground text-[12px]">
                本店代客点单 · 与顾客点单同一界面
              </Text>
            </View>
          </View>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="扫码点单"
            onPress={openScanner}
            className="border-border bg-card active:opacity-80 h-10 w-10 items-center justify-center rounded-full border"
          >
            <Icon as={ScanLine} size={18} className="text-foreground" />
          </Pressable>
        </View>

        <View className="flex-1 px-4 pt-1">
          {/* 两张主卡片：堂食点单 / 打包外带 */}
          <View className="gap-3">
            {ENTRY_CARDS.map((card) => {
              const active = pendingEntry === card.key;
              return (
                <Pressable
                  key={card.key}
                  accessibilityRole="button"
                  accessibilityLabel={card.title}
                  accessibilityState={{ selected: active }}
                  onPress={() => {
                    // 堂食：直接进选桌流程（真入口）；打包外带：接口未上线，展开「待接入」说明
                    if (card.key === "dineIn") {
                      setPendingEntry(null);
                      setScanError(null);
                      setStage({ kind: "dineIn" });
                      return;
                    }
                    setPendingEntry(active ? null : card.key);
                  }}
                  className={`bg-card active:opacity-85 flex-row items-center gap-3.5 rounded-3xl border p-4 ${
                    active ? "border-primary/50" : "border-border/70"
                  }`}
                >
                  <View className="bg-primary/10 h-12 w-12 items-center justify-center rounded-2xl">
                    <Icon as={card.icon} size={22} className="text-primary" />
                  </View>
                  <View className="flex-1">
                    <Text className="text-foreground text-[16px] font-bold">{card.title}</Text>
                    <Text className="text-muted-foreground mt-0.5 text-[12px] leading-4">
                      {card.description}
                    </Text>
                  </View>
                  <Icon as={ChevronRight} size={18} className="text-muted-foreground" />
                </Pressable>
              );
            })}
          </View>

          {/* 待接入说明：点哪张卡就展示哪张卡缺什么（不造假单、不遮遮掩掩） */}
          {pendingCard ? (
            <PendingFeature
              key={pendingCard.key}
              title={pendingCard.title}
              state={featureState(pendingCard.feature)}
            />
          ) : null}

          {/* 顾客点单唯一入口说明 */}
          <View className="mt-4 flex-row items-start gap-2 px-1">
            <Icon as={ShieldCheck} size={14} className="text-muted-foreground mt-0.5" />
            <Text variant="muted" className="flex-1 text-xs leading-5">
              菜单与下单只有一套界面（顾客点单页），App
              只负责入口与展示。右上角「扫码」可直接扫桌台二维码进入顾客视角；
              员工代客入口与打包外带正在等待后端换票 /
              外带接口落地，届时上面两张卡片会直接打开同一套点单界面。
            </Text>
          </View>

          {env.isDev ? (
            <Text variant="muted" className="mt-3 px-1 text-[11px]">
              开发环境点单页地址：{env.consumerAppUrl}
            </Text>
          ) : null}
        </View>
      </ScrollView>
    </Screen>
  );
}
