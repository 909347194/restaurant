import { useCallback, useRef, useState } from "react";
import { ActivityIndicator, BackHandler, Linking, View } from "react-native";
import { WebView } from "react-native-webview";
import { useFocusEffect } from "expo-router";
import { RefreshCw, RotateCcw, TriangleAlert } from "lucide-react-native";

import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { env } from "@/src/core/config/env";
import {
  isAllowedOrderingUrl,
  orderingBootstrapHeaders,
  orderingOrigin,
} from "../lib/scan-payload";

/**
 * pinggy 免费隧道警告页的兜底自动放行（正常情况下用不到，见 scan-payload.ts 的打点说明）。
 *
 * 万一放行 Cookie 没拿到（打点响应异常 / Cookie 过期），页面会落到 pinggy 的英文警告页——
 * 那页自带全局 `access()`：发一次带 `X-Pinggy-No-Screen-Cookie` 的 XHR 存下 Cookie 再刷新。
 * 这里在加载完成后识别到该页就替用户点一次「Enter site」，不让店员看到英文警告页。
 */
const PINGGY_AUTO_ENTER_JS = `(function(){try{var t=(document.body&&document.body.innerText)||"";if(typeof window.access==="function"&&/trust this website/i.test(t)){window.access();}}catch(e){}return true;})();true;`;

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
  /** 本次加载是否已经失败（onError / onHttpError 置位，onLoadStart 复位） */
  const failedRef = useRef(false);

  const origin = orderingOrigin(env.consumerAppUrl);
  // pinggy 隧道域名才需要先「打点」拿放行 Cookie（详见 scan-payload.ts 的注释）；
  // 本机 / 正式域名直接进 page 阶段，没有这一次额外请求
  const bootstrapHeaders = orderingBootstrapHeaders(env.consumerAppUrl);
  /**
   * 两段式加载：
   * - prime：带 `X-Pinggy-No-Screen-Cookie: true` 请求一次（pinggy 回 200 空体 + Set-Cookie），
   *   把放行 Cookie 存进 WebView 的 CookieJar；
   * - page：去掉请求头重新加载真实点单页，文档 / JS / CSS / 接口全凭 Cookie 放行。
   */
  const [phase, setPhase] = useState<"prime" | "page">(() => (bootstrapHeaders ? "prime" : "page"));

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
    failedRef.current = false;
    // Cookie 可能已过期（pinggy 放行 Cookie 只有 10 分钟）：重试时从打点阶段重来
    setPhase(bootstrapHeaders ? "prime" : "page");
    setReloadKey((key) => key + 1);
  };

  return (
    <View className="flex-1">
      {/* react-native-webview@14 的 index.d.ts 把类声明为 WebView<P = undefined> extends Component<WebViewProps & P>，
          默认泛型 undefined 会让 WebViewProps & undefined 塌成 never；显式传空对象类型恢复真实 props 类型 */}
      <WebView<Record<never, never>>
        key={`${reloadKey}-${phase}`}
        ref={webViewRef}
        source={{
          uri: url,
          ...(phase === "prime" && bootstrapHeaders ? { headers: bootstrapHeaders } : {}),
        }}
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
        injectedJavaScript={PINGGY_AUTO_ENTER_JS}
        onLoadStart={() => {
          setLoading(true);
          setLoadError(null);
          failedRef.current = false;
        }}
        onError={() => {
          failedRef.current = true;
          setLoading(false);
          setLoadError("点单页加载失败，请检查网络后重试。");
        }}
        onHttpError={(event) => {
          failedRef.current = true;
          setLoading(false);
          setLoadError(`点单页加载失败（HTTP ${event.nativeEvent.statusCode}），请稍后重试。`);
        }}
        onLoadEnd={() => {
          if (phase === "prime" && !failedRef.current) {
            // 打点响应是 200 空体 + Set-Cookie：立刻换页重载真实点单页（继续显示「正在打开点单页…」）
            setPhase("page");
            return;
          }
          setLoading(false);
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
