/**
 * App 内轻触感反馈（不出声，只用于「不在当前页面时来了新消息 / 新公告」这类轻提示）。
 *
 * 平台差异（Expo Haptics 官方文档）：
 * - iOS：`impactAsync(Light)` → Taptic Engine 轻冲击；低电量模式 / 系统关闭触感 / 相机或听写占用时系统自动不震（无需处理）；
 * - Android：官方不建议用旧 Vibrator API 的 `impactAsync`，推荐 `performAndroidHapticsAsync`
 *   （走系统 HapticFeedbackConstants，不需要 VIBRATE 权限，手感与系统控件一致）；
 *   这里取 `Context_Click`——一次短促轻点，对应 iOS 的 Light。
 * 任何失败都吞掉：触感是锦上添花，不能影响消息展示或页面逻辑。
 */
import * as Haptics from "expo-haptics";
import { Platform } from "react-native";

export function lightTap(): void {
  const task =
    Platform.OS === "android"
      ? Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Context_Click)
      : Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  void task.catch(() => {});
}
