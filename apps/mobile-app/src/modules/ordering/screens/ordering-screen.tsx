import { useCallback, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { ChevronRight, Package, ScanLine, ShieldCheck, UtensilsCrossed } from "lucide-react-native";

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
import { OrderingWebView } from "../components/ordering-webview";
import { QrScanner } from "../components/qr-scanner";
import { resolveOrderingUrl } from "../lib/scan-payload";

type OrderingStage = { kind: "idle" } | { kind: "scanning" } | { kind: "ordering"; url: string };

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
 * 边界（用户 2026-12-21 明确）：App 侧只做「壳与入口」；点单逻辑（员工换票、代客身份、
 * H5 外带模式、consumer 通道改动）只出设计（docs/design/2026-12-21-顾客点单员工入口与H5外带模式设计.md），
 * 不由 App 实现。两张卡片所依赖的换票 / 外带接口尚未上线，因此这里如实展示「待接入」，
 * 不造假单、也不自造一套原生点单 UI——菜单与下单永远只有 web-consumer 这一套界面。
 *
 * 当前唯一已通的路径是「右上角扫码」：扫桌台二维码 → 同源校验 → WebView 打开顾客点单页。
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
    setStage({ kind: "ordering", url: result.url });
  }, []);

  if (stage.kind === "scanning") {
    return <QrScanner errorMessage={scanError} onScanned={handleScanned} onCancel={closeScanner} />;
  }

  if (stage.kind === "ordering") {
    return (
      <Screen>
        <ScreenHeader
          title="顾客点单"
          showBack={!embedded}
          description="顾客视角 · 由门店点单页承载"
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
                  onPress={() => setPendingEntry(active ? null : card.key)}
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
