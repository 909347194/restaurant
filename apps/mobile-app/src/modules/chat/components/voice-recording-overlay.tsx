import { useEffect } from "react";
import { View, type ViewProps } from "react-native";
import {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import { Mic, Trash2 } from "lucide-react-native";
import { STORE_CHAT_VOICE_MAX_MS } from "@restaurant/shared";

import { Icon } from "@/components/ui/icon";
import { AnimatedView } from "@/src/core/ui/animated-view";
import { Text } from "@/components/ui/text";
import { cn } from "@/lib/utils";
import { formatRecordingClock } from "../lib/chat-media";
import type { VoiceRecorderPhase } from "../hooks/use-voice-recorder";

/**
 * 语音录制悬浮浮层（参考微信 / 主流语音助手的录音反馈）：
 * - 麦克风徽标 + 扩散光环呼吸动画：录音进行中有节奏地向外扩散，示意正在收音；
 * - 声波条：7 根高低错落的竖条按不同节奏上下起伏（reanimated UI 线程动画，不占用 JS 帧）；
 * - 计时与 15 秒上限进度条：让用户知道已录多久、还剩多少；
 * - 上滑越过取消阈值时整体切换为红色警示态（麦克风变垃圾桶、「松开手指，取消发送」），
 *   给用户「现在松手是取消」的明确预期，而不是松手后才突然消失。
 *
 * 浮层 `pointerEvents="none"`，不拦截输入框 / 「按住说话」按钮的按压与滑动。
 */
const BAR_SPECS = [
  { height: 10, delay: 0, duration: 420 },
  { height: 17, delay: 70, duration: 520 },
  { height: 24, delay: 140, duration: 380 },
  { height: 28, delay: 40, duration: 460 },
  { height: 21, delay: 110, duration: 400 },
  { height: 14, delay: 20, duration: 500 },
  { height: 9, delay: 90, duration: 360 },
] as const;

function WaveBar({
  height,
  delay,
  duration,
  active,
  color,
}: {
  height: number;
  delay: number;
  duration: number;
  active: boolean;
  color: string;
}) {
  const scale = useSharedValue(0.35);

  useEffect(() => {
    if (!active) {
      cancelAnimation(scale);
      scale.value = withTiming(0.35, { duration: 180 });
      return;
    }
    scale.value = withDelay(
      delay,
      withRepeat(
        withTiming(1, { duration, easing: Easing.inOut(Easing.quad) }),
        -1,
        true,
      ),
    );
    return () => cancelAnimation(scale);
  }, [active, delay, duration, scale]);

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{ scaleY: scale.value }],
  }));

  return (
    <AnimatedView
      style={
        [
          { width: 3.5, height, borderRadius: 2, backgroundColor: color },
          animatedStyle,
        ] as ViewProps["style"]
      }
    />
  );
}

function MicBadge({ recording, cancel }: { recording: boolean; cancel: boolean }) {
  const pulse = useSharedValue(0);

  useEffect(() => {
    if (!recording) {
      cancelAnimation(pulse);
      pulse.value = withTiming(0, { duration: 160 });
      return;
    }
    pulse.value = 0;
    pulse.value = withRepeat(
      withTiming(1, { duration: 1200, easing: Easing.out(Easing.quad) }),
      -1,
      false,
    );
    return () => cancelAnimation(pulse);
  }, [pulse, recording]);

  const haloStyle = useAnimatedStyle(() => ({
    opacity: 0.45 * (1 - pulse.value),
    transform: [{ scale: 1 + pulse.value * 0.75 }],
  }));

  return (
    <View className="h-10 w-10 items-center justify-center">
      <AnimatedView
        style={
          [
            {
              position: "absolute",
              width: 34,
              height: 34,
              borderRadius: 17,
              backgroundColor: cancel ? "#DC2626" : "#EF4444",
            },
            haloStyle,
          ] as ViewProps["style"]
        }
      />
      <View
        className={cn(
          "h-9 w-9 items-center justify-center rounded-full",
          cancel ? "bg-[#DC2626]" : "bg-[#EF4444]",
        )}
      >
        <Icon as={cancel ? Trash2 : Mic} size={17} className="text-white" />
      </View>
    </View>
  );
}

export interface VoiceRecordingOverlayProps {
  phase: Exclude<VoiceRecorderPhase, "idle" | "holding"> | VoiceRecorderPhase;
  durationMs: number;
  willCancel: boolean;
}

export function VoiceRecordingOverlay({
  phase,
  durationMs,
  willCancel,
}: VoiceRecordingOverlayProps) {
  const recording = phase === "recording";
  const cancel = recording && willCancel;
  const clock = formatRecordingClock(durationMs);
  const progress = Math.min(1, Math.max(0, durationMs / STORE_CHAT_VOICE_MAX_MS));
  const remainingSec = Math.max(0, Math.ceil((STORE_CHAT_VOICE_MAX_MS - durationMs) / 1000));

  const hintText =
    phase === "starting"
      ? "授权并准备麦克风，请稍候…"
      : phase === "finishing"
        ? "正在处理语音…"
        : cancel
          ? "松开手指，取消发送"
          : `松开发送 · 上滑取消${remainingSec <= 3 ? `（还剩 ${remainingSec} 秒）` : ""}`;

  return (
    <View
      pointerEvents="none"
      style={{ position: "absolute", left: 0, right: 0, bottom: 14 }}
      className="items-center"
    >
      <View
        style={[
          {
            shadowColor: "#0F172A",
            shadowOpacity: 0.28,
            shadowRadius: 16,
            shadowOffset: { width: 0, height: 6 },
            elevation: 10,
          },
        ]}
        className={cn(
          "w-[252px] rounded-[22px] px-4 pb-3 pt-3.5",
          cancel ? "bg-[#7F1D1D]" : "bg-[#0F172A]/95",
        )}
      >
        <View className="flex-row items-center gap-2.5">
          <MicBadge recording={recording} cancel={cancel} />

          <View className="h-8 flex-1 flex-row items-center justify-center gap-[3.5px]">
            {BAR_SPECS.map((bar, index) => (
              <WaveBar
                key={index}
                height={bar.height}
                delay={bar.delay}
                duration={bar.duration}
                active={recording}
                color={cancel ? "#FCA5A5" : "#FFFFFF"}
              />
            ))}
          </View>

          <Text className="text-[13px] font-semibold tabular-nums text-white">
            {phase === "recording" ? clock : phase === "starting" ? "--:--" : "✓"}
          </Text>
        </View>

        <View className="bg-white/15 mt-3 h-[3px] overflow-hidden rounded-full">
          <View
            style={{
              width: `${Math.round(progress * 100)}%`,
              backgroundColor: cancel ? "#FCA5A5" : "#FFFFFF",
            }}
            className="h-full rounded-full"
          />
        </View>

        <Text
          className={cn(
            "mt-2 text-center text-[11px] font-medium leading-4",
            cancel ? "text-[#FEE2E2]" : "text-white/65",
          )}
        >
          {hintText}
        </Text>
      </View>
    </View>
  );
}