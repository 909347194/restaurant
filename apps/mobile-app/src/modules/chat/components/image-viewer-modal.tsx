import { useEffect } from "react";
import { Image } from "expo-image";
import {
  Modal,
  Pressable,
  StyleSheet,
  View,
  useWindowDimensions,
} from "react-native";
import { Gesture, GestureDetector, GestureHandlerRootView } from "react-native-gesture-handler";
import {
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { X } from "lucide-react-native";

import { Icon } from "@/components/ui/icon";
import { AnimatedView } from "@/src/core/ui/animated-view";
import { Text } from "@/components/ui/text";
import { Toast } from "@/src/core/ui/toast";
import { cachedImageSource } from "../lib/image-cache";

const MAX_SCALE = 4;
const DOUBLE_TAP_SCALE = 2.5;

/**
 * 可缩放的全屏图片查看器（参考微信图片预览）：
 * - 点击聊天图片放大到全屏（contain 完整展示）；
 * - 双指捏合 1x–4x 缩放、放大后单指拖动查看局部、双击在 1x / 2.5x 间切换；
 * - 底部「保存到手机相册」直接保存，成功/失败只用 Toast 提示，不弹确认框；
 * - 每次打开/切换图片自动复位缩放（内部按 uri 重新挂载）。
 */
export interface ChatImageViewerSource {
  uri: string;
  headers?: Record<string, string>;
  cacheKey?: string;
}

export interface ImageViewerModalProps {
  visible: boolean;
  source: ChatImageViewerSource | null;
  title?: string;
  onClose: () => void;
  /** 提供则显示底部「保存到手机相册」按钮 */
  onSave?: () => void;
  saving?: boolean;
  /** 提示文案（保存成功/失败），在弹层内再渲染一份，避免被 Modal 遮挡 */
  toastMessage?: string | null;
  insetTop: number;
  insetBottom: number;
}

function resolveSourceKey(source: ChatImageViewerSource | null): string {
  if (!source) return "none";
  return source.cacheKey ?? source.uri;
}

function ZoomableImage({ source }: { source: ChatImageViewerSource }) {
  const { width: winW, height: winH } = useWindowDimensions();
  const scale = useSharedValue(1);
  const savedScale = useSharedValue(1);
  const translateX = useSharedValue(0);
  const translateY = useSharedValue(0);
  const savedTranslateX = useSharedValue(0);
  const savedTranslateY = useSharedValue(0);

  // 尺寸变化（横竖屏切换）时把偏移收回合法范围
  useEffect(() => {
    const maxX = (Math.max(winW, 1) * (savedScale.value - 1)) / 2;
    const maxY = (Math.max(winH, 1) * (savedScale.value - 1)) / 2;
    translateX.value = Math.min(Math.max(translateX.value, -maxX), maxX);
    translateY.value = Math.min(Math.max(translateY.value, -maxY), maxY);
    savedTranslateX.value = translateX.value;
    savedTranslateY.value = translateY.value;
  }, [winW, winH, savedScale, savedTranslateX, savedTranslateY, translateX, translateY]);

  const pinch = Gesture.Pinch()
    .onUpdate((event) => {
      "worklet";
      const next = savedScale.value * event.scale;
      scale.value = Math.min(Math.max(next, 1), MAX_SCALE);
    })
    .onEnd(() => {
      "worklet";
      if (scale.value <= 1.02) {
        scale.value = withTiming(1);
        translateX.value = withTiming(0);
        translateY.value = withTiming(0);
        savedScale.value = 1;
        savedTranslateX.value = 0;
        savedTranslateY.value = 0;
        return;
      }
      savedScale.value = scale.value;
      const maxX = (winW * (savedScale.value - 1)) / 2;
      const maxY = (winH * (savedScale.value - 1)) / 2;
      const clampedX = Math.min(Math.max(translateX.value, -maxX), maxX);
      const clampedY = Math.min(Math.max(translateY.value, -maxY), maxY);
      translateX.value = withTiming(clampedX);
      translateY.value = withTiming(clampedY);
      savedTranslateX.value = clampedX;
      savedTranslateY.value = clampedY;
    });

  const pan = Gesture.Pan()
    .onUpdate((event) => {
      "worklet";
      if (savedScale.value <= 1) return;
      const maxX = (winW * (savedScale.value - 1)) / 2;
      const maxY = (winH * (savedScale.value - 1)) / 2;
      translateX.value = Math.min(Math.max(savedTranslateX.value + event.translationX, -maxX), maxX);
      translateY.value = Math.min(Math.max(savedTranslateY.value + event.translationY, -maxY), maxY);
    })
    .onEnd(() => {
      "worklet";
      savedTranslateX.value = translateX.value;
      savedTranslateY.value = translateY.value;
    });

  const doubleTap = Gesture.Tap()
    .numberOfTaps(2)
    .maxDelay(260)
    .onEnd((_event, success) => {
      "worklet";
      if (!success) return;
      const zoomed = savedScale.value > 1.02;
      const next = zoomed ? 1 : DOUBLE_TAP_SCALE;
      scale.value = withTiming(next);
      translateX.value = withTiming(0);
      translateY.value = withTiming(0);
      savedScale.value = next;
      savedTranslateX.value = 0;
      savedTranslateY.value = 0;
    });

  const composed = Gesture.Simultaneous(pinch, pan, doubleTap);

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: translateX.value },
      { translateY: translateY.value },
      { scale: scale.value },
    ],
  }));

  return (
    <GestureDetector gesture={composed}>
      <AnimatedView
        style={[StyleSheet.absoluteFill, animatedStyle] as import("react-native").ViewProps["style"]}
      >
        <Image
          source={cachedImageSource(source)}
          contentFit="contain"
          cachePolicy="memory-disk"
          style={styles.zoomImage}
        />
      </AnimatedView>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  zoomImage: { flex: 1, width: "100%", height: "100%" },
  modalRoot: { flex: 1, backgroundColor: "#000" },
});

export function ImageViewerModal({
  visible,
  source,
  title = "图片",
  onClose,
  onSave,
  saving = false,
  toastMessage = null,
  insetTop,
  insetBottom,
}: ImageViewerModalProps) {
  const sourceKey = resolveSourceKey(source);

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <GestureHandlerRootView style={styles.modalRoot}>
        <View
          style={{ paddingTop: Math.max(insetTop, 12) + 8 }}
          className="flex-row items-center justify-between px-4 pb-3"
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="关闭图片预览"
            hitSlop={8}
            onPress={onClose}
            className="h-10 w-10 items-center justify-center rounded-full bg-white/10 active:opacity-75"
          >
            <Icon as={X} size={22} className="text-white" />
          </Pressable>
          <Text className="text-[15px] font-semibold text-white">{title}</Text>
          <View className="h-10 w-10" />
        </View>

        <View className="flex-1 overflow-hidden">
          {source ? (
            <ZoomableImage key={sourceKey} source={source} />
          ) : (
            <View className="flex-1 items-center justify-center">
              <Text className="text-[13px] text-white/70">图片不可用</Text>
            </View>
          )}
        </View>

        {onSave ? (
          <View
            style={{ paddingBottom: Math.max(insetBottom, 16) + 8 }}
            className="items-center px-5 pt-4"
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="保存到手机相册"
              disabled={saving}
              onPress={onSave}
              className="rounded-full border border-white/25 px-6 py-2.5 active:opacity-75"
            >
              <Text className="text-[14px] font-semibold text-white">
                {saving ? "正在保存…" : "保存到手机相册"}
              </Text>
            </Pressable>
          </View>
        ) : (
          <View style={{ paddingBottom: Math.max(insetBottom, 16) + 8 }} />
        )}

        <Toast message={toastMessage} bottom={Math.max(insetBottom, 16) + 84} />
      </GestureHandlerRootView>
    </Modal>
  );
}