import { useCallback, useState } from "react";
import { View } from "react-native";
import { ScanLine, ShieldCheck } from "lucide-react-native";

import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { env } from "@/src/core/config/env";
import { InlineError } from "@/src/core/ui/inline-error";
import { Screen, ScreenScroll } from "@/src/core/ui/screen";
import { ScreenHeader } from "@/src/core/ui/screen-header";
import { OrderingWebView } from "../components/ordering-webview";
import { QrScanner } from "../components/qr-scanner";
import { resolveOrderingUrl } from "../lib/scan-payload";

type OrderingStage = { kind: "idle" } | { kind: "scanning" } | { kind: "ordering"; url: string };

/**
 * 顾客点单模式（App 内的「点单模式」）。
 *
 * 只有一套界面：顾客点单页由 web-consumer（H5）承载，App 负责原生扫码、同源校验与容器。
 * 因此菜单、规格加价、共享购物车、本桌订单与顾客扫桌码看到的是同一份实现、同一份数据，
 * 样式与业务改版也不需要重新发版 App。App 内不复制第二套点单 UI。
 *
 * 注意：员工「代客点单 / 收银」不在这里，走底部「门店」页的现场入口（员工令牌 + POS 接口）。
 */
export function OrderingScreen({ embedded = false }: { embedded?: boolean } = {}) {
  const [stage, setStage] = useState<OrderingStage>({ kind: "idle" });
  const [scanError, setScanError] = useState<string | null>(null);

  const openScanner = useCallback(() => {
    setScanError(null);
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

  return (
    <Screen>
      <ScreenHeader
        title="顾客点单"
        showBack={!embedded}
        description="与顾客扫桌码看到的是同一个点单界面"
      />
      <ScreenScroll>
        <View className="border-border/70 bg-card items-center gap-3 rounded-3xl border p-6">
          <View className="bg-primary/10 h-16 w-16 items-center justify-center rounded-2xl">
            <Icon as={ScanLine} size={26} className="text-primary" />
          </View>
          <Text variant="large">扫描桌台二维码开始点单</Text>
          <Text variant="muted" className="text-center text-xs leading-5">
            点单界面只有一套：由门店顾客点单页承载，App 负责扫码与展示。菜单、规格加价、共享购物车、
            本桌订单与桌上 H5 完全一致，改版后也无需更新 App。
          </Text>
          <Button size="lg" className="mt-2 self-stretch" onPress={openScanner}>
            <Icon as={ScanLine} size={18} className="text-primary-foreground" />
            <Text>扫描桌码</Text>
          </Button>
        </View>

        <InlineError message={scanError} />

        <View className="mt-4 flex-row items-start gap-2 px-1">
          <Icon as={ShieldCheck} size={14} className="text-muted-foreground mt-0.5" />
          <Text variant="muted" className="flex-1 text-xs leading-5">
            扫码后进入顾客点单页：游客身份只在该页面内有效，不会读取或影响你的员工登录状态。
            员工代客点单 / 结账请走底部「门店」页的现场入口。
          </Text>
        </View>

        {env.isDev ? (
          <Text variant="muted" className="mt-3 text-[11px]">
            开发环境点单页地址：{env.consumerAppUrl}
          </Text>
        ) : null}
      </ScreenScroll>
    </Screen>
  );
}
