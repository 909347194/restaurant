import { useState } from "react";
import { View } from "react-native";
import { useMutation } from "@tanstack/react-query";
import { createConsumerApi } from "@restaurant/consumer-core";
import { ScanLine, Wifi } from "lucide-react-native";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { InlineError } from "@/src/core/ui/inline-error";
import { Screen, ScreenScroll } from "@/src/core/ui/screen";
import { ScreenHeader } from "@/src/core/ui/screen-header";
import { PendingFeature } from "@/src/core/ui/pending-feature";
import { featureState } from "@/src/core/features/availability";
import { env } from "@/src/core/config/env";
import { createConsumerHttpAdapter } from "../adapters/http.adapter";
import { useOrderingStore } from "../ordering.store";
import { useOrderingRealtime } from "../hooks/use-ordering-realtime";

const STATUS_LABELS: Record<string, string> = {
  connected: "实时已连通",
  reconnecting: "重连中…",
  disconnected: "未连接",
};

/**
 * 顾客点单模式入口。
 *
 * 这里刻意**不**再做一套"菜单 + 购物车 + 提交"的 UI：
 * 顾客点单的界面与逻辑已由 web-consumer（H5 扫码）承载，其业务规则（共享购物车、
 * 规格/选项加价、售罄拦截、幂等 opId、提交后进度）全部沉在 packages/consumer-core 里。
 * App 端只做三件壳该做的事：注入适配器（HTTP/存储/实时）、持有游客令牌、挂实时失效。
 * 若再复制一套界面，两份 UI 的加价预览与售罄提示必然分叉，最后变成"App 显示的价格和
 * 桌上小程序不一样"——这是本项目明确要避免的。
 *
 * 当前状态：壳已就绪（适配器 + 实时 + 令牌态），只差扫码入口与页面渲染。
 * 开发环境下提供一次真实接口自检，用来验证适配器与后端是通的（读公开门店列表）。
 */
export function OrderingScreen() {
  const session = useOrderingStore((state) => state.session);
  const leave = useOrderingStore((state) => state.leave);
  const realtimeStatus = useOrderingRealtime();
  const [checkError, setCheckError] = useState<string | null>(null);

  const api = createConsumerApi(createConsumerHttpAdapter());

  const selfCheck = useMutation({
    mutationFn: () => api.listStores(),
    onSuccess: (stores) => setCheckError(`适配器连通正常，后端返回 ${stores.length} 家可点单门店`),
    onError: (error: unknown) => setCheckError(error instanceof Error ? error.message : "自检失败"),
  });

  return (
    <Screen>
      <ScreenHeader title="顾客点单" description="由桌台二维码进入的顾客自助点单" />
      <ScreenScroll>
        <View className="border-border bg-card items-center gap-3 rounded-2xl border p-6">
          <View className="bg-primary/10 h-14 w-14 items-center justify-center rounded-2xl">
            <Icon as={ScanLine} size={26} className="text-primary" />
          </View>
          <Text variant="large">扫描桌台二维码开始点单</Text>
          <Text variant="muted" className="text-center text-xs leading-5">
            桌码由收银台生成（含门店 + 桌台 + HMAC 签名）。扫码后由服务端校验并签发游客令牌，
            本页随即切换到该桌的菜单与购物车。
          </Text>
        </View>

        {session ? (
          <View className="border-border mt-4 rounded-2xl border p-4">
            <View className="flex-row items-center justify-between">
              <Text className="font-semibold">{session.tableName}</Text>
              <Badge variant="secondary">
                <Text>{STATUS_LABELS[realtimeStatus] ?? realtimeStatus}</Text>
              </Badge>
            </View>
            <Text variant="muted" className="mt-1 text-xs">
              令牌仅本顿饭有效，退出后需重新扫码
            </Text>
            <Button variant="outline" size="sm" className="mt-3 self-start" onPress={leave}>
              <Text>结束本桌点单</Text>
            </Button>
          </View>
        ) : null}

        <View className="mt-4">
          <PendingFeature title="顾客点单界面" state={featureState("ordering")} className="mt-0" />
        </View>

        {env.isDev ? (
          <View className="mt-5">
            <Button
              variant="secondary"
              size="sm"
              disabled={selfCheck.isPending}
              onPress={() => selfCheck.mutate()}
            >
              <Icon as={Wifi} size={16} className="text-foreground" />
              <Text>{selfCheck.isPending ? "自检中…" : "自检：验证适配器与后端连通"}</Text>
            </Button>
            <InlineError message={checkError} />
            <Text variant="muted" className="mt-2 text-xs leading-5">
              仅开发环境可见。它走的是同一套 consumer 适配器（/api/v1/consumer/stores），
              通过即说明前缀剥离、游客令牌注入与拆包逻辑都对。
            </Text>
          </View>
        ) : null}
      </ScreenScroll>
    </Screen>
  );
}
