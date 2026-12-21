import { useCallback, useRef, useState } from "react";
import { ActivityIndicator, BackHandler, Linking, View } from "react-native";
import { WebView } from "react-native-webview";
import { useFocusEffect } from "expo-router";
import { RefreshCw, RotateCcw, TriangleAlert } from "lucide-react-native";

import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { env } from "@/src/core/config/env";
import { isAllowedOrderingUrl, orderingOrigin, orderingRequestHeaders } from "../lib/scan-payload";

export interface OrderingWebViewProps {
  /** 已通过 resolveOrderingUrl 校验并规范化的点单页地址（含 /scan?...） */
  url: string;
  onRescan: () => void;
}

/**
 * 顾客点单 WebView 容器。
 *
 * 设计取舍（见 docs/design/2026-12-20-移动APP工程结构与信息架构设计.md §9）：
 * 顾客点单界面只在 web-consumer 实现一次，App 只是它的壳。因此这里**不写任何点单业务**，
 * 只负责边界：
 * 1. 同源白名单：只放行点单页域名；站外链接交给系统浏览器，非 http(s) 一律拦下；
 * 2. 加载/失败态：首屏骨架 + 原生错误页（重试 / 重新扫码），不把白屏甩给店员；
 * 3. 返回栈：Android 硬件返回先在 WebView 历史里退，退无可退才交给路由；
 * 4. 令牌隔离：游客令牌由 H5 存在 WebView 自己的 localStorage，与员工 SecureStore 物理隔离。
 */
export function OrderingWebView({ url, onRescan }: OrderingWebViewProps) {
  const webViewRef = useRef<WebView>(null);
  // 是否还有 WebView 历史可退：react-native-webview 不在 ref 上暴露 canGoBack，
  // 只能在导航状态回调里记录，再供硬件返回键读取
  const canGoBackRef = useRef(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const origin = orderingOrigin(env.consumerAppUrl);
  // 仅当点单页是 pinggy 隧道域名时带（跳过 pinggy 的「Caution…」英文警告页，详见 scan-payload.ts）
  const requestHeaders = orderingRequestHeaders(env.consumerAppUrl);

  useFocusEffect(
    useCallback(() => {
      const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
        if (canGoBackRef.current) {
          webViewRef.current?.goBack();
          return true;
        }
        return false; // 交给路由：回到上一页（工作台）
      });
      return () => subscription.remove();
    }, []),
  );

  const retry = () => {
    setLoadError(null);
    setLoading(true);
    setReloadKey((key) => key + 1);
  };

  return (
    <View className="flex-1">
      {/* react-native-webview@14 的 index.d.ts 把类声明为 WebView<P = undefined> extends Component<WebViewProps & P>，
          默认泛型 undefined 会让 WebViewProps & undefined 塌成 never；显式传空对象类型恢复真实 props 类型 */}
      <WebView<Record<never, never>>
        key={reloadKey}
        ref={webViewRef}
        source={{ uri: url, ...(requestHeaders ? { headers: requestHeaders } : {}) }}
        style={{ flex: 1 }}
        originWhitelist={origin ? [origin] : []}
        onShouldStartLoadWithRequest={(request) => {
          if (isAllowedOrderingUrl(request.url, env.consumerAppUrl)) return true;
          // 站外 http(s) 链接用系统浏览器打开；tel:/weixin:/自定义 scheme 等一律拦下
          if (/^https?:\/\//i.test(request.url)) void Linking.openURL(request.url);
          return false;
        }}
        onNavigationStateChange={(state) => {
          canGoBackRef.current = state.canGoBack;
        }}
        onLoadStart={() => {
          setLoading(true);
          setLoadError(null);
        }}
        onLoadEnd={() => setLoading(false)}
        onError={() => {
          setLoading(false);
          setLoadError("点单页加载失败，请检查网络后重试。");
        }}
        onHttpError={(event) => {
          setLoading(false);
          setLoadError(`点单页加载失败（HTTP ${event.nativeEvent.statusCode}），请稍后重试。`);
        }}
        javaScriptEnabled
        domStorageEnabled
        setSupportMultipleWindows={false}
        allowsBackForwardNavigationGestures
      />

      {loading && !loadError ? (
        <View className="bg-background/90 absolute inset-0 items-center justify-center gap-3">
          <ActivityIndicator />
          <Text variant="muted">正在打开点单页…</Text>
        </View>
      ) : null}

      {loadError ? (
        <View className="bg-background absolute inset-0 items-center justify-center gap-3 px-6">
          <View className="bg-destructive/10 h-12 w-12 items-center justify-center rounded-full">
            <Icon as={TriangleAlert} size={22} className="text-destructive" />
          </View>
          <Text className="text-center font-semibold">点单页打不开</Text>
          <Text variant="muted" className="text-center text-sm leading-5">
            {loadError}
          </Text>
          <View className="mt-2 flex-row gap-2">
            <Button onPress={retry}>
              <Icon as={RefreshCw} size={16} className="text-primary-foreground" />
              <Text>重试</Text>
            </Button>
            <Button variant="outline" onPress={onRescan}>
              <Icon as={RotateCcw} size={16} className="text-foreground" />
              <Text>重新扫码</Text>
            </Button>
          </View>
        </View>
      ) : null}
    </View>
  );
}
