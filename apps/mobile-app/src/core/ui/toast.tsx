import { useCallback, useEffect, useRef, useState } from "react";
import { View } from "react-native";

import { Text } from "@/components/ui/text";

/**
 * 轻量 Toast（参考微信「已保存到手机相册」这类即时提示）：
 * - 只提示、不打断操作：不需要用户点「确定」，2.2 秒后自动消失；
 * - 页面内绝对定位（父容器需铺满屏幕，如 Screen 或全屏 Modal 根 View）；
 * - 由 useToast 统一管理计时器，连续触发时后一条覆盖前一条并重新计时。
 */
const TOAST_DURATION_MS = 2200;

export interface ToastController {
  message: string | null;
  show: (message: string) => void;
  hide: () => void;
}

export function useToast(): ToastController {
  const [message, setMessage] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const hide = useCallback(() => {
    clearTimer();
    setMessage(null);
  }, [clearTimer]);

  const show = useCallback(
    (next: string) => {
      const text = next.trim();
      if (!text) return;
      clearTimer();
      setMessage(text);
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        setMessage(null);
      }, TOAST_DURATION_MS);
    },
    [clearTimer],
  );

  useEffect(() => clearTimer, [clearTimer]);

  return { message, show, hide };
}

export interface ToastProps {
  message: string | null;
  /** 距容器底部偏移（px），默认 96（输入栏上方） */
  bottom?: number;
}

export function Toast({ message, bottom = 96 }: ToastProps) {
  if (!message) return null;
  return (
    <View
      pointerEvents="none"
      style={{ position: "absolute", left: 24, right: 24, bottom }}
      className="items-center"
    >
      <View className="max-w-[280px] rounded-2xl bg-[#0F172A]/85 px-4 py-2.5">
        <Text className="text-center text-[13px] font-medium leading-[19px] text-white">
          {message}
        </Text>
      </View>
    </View>
  );
}