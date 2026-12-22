import { useCallback, useRef, useState } from "react";
import { BackHandler, Linking, Pressable, useWindowDimensions, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from "expo-camera";
import { useFocusEffect } from "expo-router";
import { ScanLine, X, Zap, ZapOff } from "lucide-react-native";

import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { InlineError } from "@/src/core/ui/inline-error";
import { LoadingState } from "@/src/core/ui/loading";

export interface QrScannerProps {
  onScanned: (raw: string) => void;
  onCancel: () => void;
  /** 扫码失败的原因（由父组件校验后回传），贴在取景框下方，不自动消失 */
  errorMessage: string | null;
}

/** 同一张码在冷却期内只上报一次：相机回调是逐帧触发的，不节流会连发几十次 */
const DUPLICATE_SCAN_COOLDOWN_MS = 1_500;

/**
 * 原生扫码取景（expo-camera）。
 *
 * 为什么扫码放原生而不是交给 WebView 里的 H5：员工在生产环境经常先扫码再决定
 * 用哪个模式；原生相机响应更快、权限可控，扫出来的内容还能先做同源校验再交给 WebView。
 */
export function QrScanner({ onScanned, onCancel, errorMessage }: QrScannerProps) {
  const [permission, requestPermission] = useCameraPermissions();
  // 取景框按视口短边缩放：横屏时高度只有 360dp 上下，写死 240 的框会把提示/错误文案顶出屏幕
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const frameSize = Math.max(140, Math.min(Math.min(windowWidth, windowHeight) * 0.52, 260));
  const [torchOn, setTorchOn] = useState(false);
  const lastScanRef = useRef<{ data: string; at: number } | null>(null);

  // 扫码页开启时，Android 硬件返回键关掉取景而不是直接退出整个页面
  useFocusEffect(
    useCallback(() => {
      const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
        onCancel();
        return true;
      });
      return () => subscription.remove();
    }, [onCancel]),
  );

  const handleBarcodeScanned = (result: BarcodeScanningResult) => {
    const now = Date.now();
    const last = lastScanRef.current;
    if (last && last.data === result.data && now - last.at < DUPLICATE_SCAN_COOLDOWN_MS) return;
    lastScanRef.current = { data: result.data, at: now };
    onScanned(result.data);
  };

  // 权限状态还没拿到（首帧）
  if (!permission) {
    return (
      <SafeAreaView className="bg-background flex-1">
        <LoadingState label="正在检查相机权限…" />
      </SafeAreaView>
    );
  }

  // 未授权：给出可操作的下一步，而不是一句"没有权限"
  if (!permission.granted) {
    const blocked = !permission.canAskAgain;
    return (
      <SafeAreaView className="bg-background flex-1">
        <View className="flex-1 items-center justify-center gap-3 px-6">
          <View className="bg-primary/10 h-14 w-14 items-center justify-center rounded-2xl">
            <Icon as={ScanLine} size={26} className="text-primary" />
          </View>
          <Text variant="large">扫描桌台二维码需要相机</Text>
          <Text variant="muted" className="text-center text-sm leading-5">
            相机只在扫码时使用，不会在后台采集，也不会保存照片。
          </Text>
          {blocked ? (
            <>
              <Text variant="muted" className="text-center text-xs leading-5">
                相机权限已被拒绝。请到系统设置中为「门店宝」开启相机权限后再回来。
              </Text>
              <Button className="mt-2" onPress={() => void Linking.openSettings()}>
                <Text>打开系统设置</Text>
              </Button>
            </>
          ) : (
            <Button className="mt-2" onPress={() => void requestPermission()}>
              <Text>允许使用相机</Text>
            </Button>
          )}
          <Button variant="ghost" onPress={onCancel}>
            <Text>暂不扫码</Text>
          </Button>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <View className="flex-1 bg-black">
      <CameraView
        style={{ flex: 1 }}
        facing="back"
        enableTorch={torchOn}
        barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
        onBarcodeScanned={handleBarcodeScanned}
      />

      {/* 覆盖层：只让按钮接收点击，其余区域事件透传给相机 */}
      <SafeAreaView
        edges={["top", "bottom", "left", "right"]}
        className="absolute inset-0"
        pointerEvents="box-none"
      >
        <View className="flex-row items-center justify-between px-4 pt-2">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="关闭扫码"
            hitSlop={12}
            onPress={onCancel}
            className="h-10 w-10 items-center justify-center rounded-full bg-black/50"
          >
            <Icon as={X} size={20} className="text-white" />
          </Pressable>
          <Text className="font-medium text-white">扫描桌台二维码</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={torchOn ? "关闭手电筒" : "打开手电筒"}
            hitSlop={12}
            onPress={() => setTorchOn((on) => !on)}
            className="h-10 w-10 items-center justify-center rounded-full bg-black/50"
          >
            <Icon as={torchOn ? ZapOff : Zap} size={20} className="text-white" />
          </Pressable>
        </View>

        <View className="flex-1 items-center justify-center" pointerEvents="none">
          <View
            style={{ width: frameSize, height: frameSize }}
            className="rounded-3xl border-2 border-white/80"
          />
          <Text className="mt-4 text-sm text-white/80">将桌台上的二维码放入框内，自动识别</Text>
          <View className="mt-3 w-full px-6">
            <InlineError message={errorMessage} />
          </View>
        </View>

        <View className="pb-2" />
      </SafeAreaView>
    </View>
  );
}
