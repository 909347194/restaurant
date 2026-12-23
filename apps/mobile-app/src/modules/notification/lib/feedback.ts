/**
 * App 内触感反馈（不出声，只用于「不在当前页面时来了新消息 / 新公告」这类提醒）。
 *
 * 两档强度：
 * - `lightTap`：通用轻提示（新公告等），iOS 用 Light 冲击 / Android 用 Context_Click；
 * - `newMessageTap`：群聊新消息提醒，比轻提示明显一档——iOS / Android 都走 Heavy 冲击，
 *   并连击两次（间隔约 130ms），避免用户反馈的「震动太弱、感觉不到」。
 *
 * 平台说明：
 * - iOS 低电量模式 / 系统关闭触感 / 相机或听写占用时系统会自动不震（无需处理）；
 * - Android 的 `impactAsync` 走 Vibrator 波形（expo-haptics 已在 manifest 声明 VIBRATE 权限，
 *   Expo Go 同样带该权限），振幅比 `performAndroidHapticsAsync(Context_Click)` 更明确。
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

/** 新消息触感全局冷却：Socket 实时事件与系统推送可能同一条消息双路到达，跨来源也只振一次 */
let lastNewMessageTapAt = 0;
const NEW_MESSAGE_TAP_COOLDOWN_MS = 1_200;

/** 群聊新消息：Heavy 双脉冲，比通用轻提示明显更强（调用方 3 秒节流 + 内部跨来源冷却） */
export function newMessageTap(): void {
  const now = Date.now();
  if (now - lastNewMessageTapAt < NEW_MESSAGE_TAP_COOLDOWN_MS) return;
  lastNewMessageTapAt = now;
  const pulse = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {});
  };
  pulse();
  setTimeout(pulse, 130);
}

/** 长按输入框进入录音：Medium 单脉冲，给用户「已开始收音」的触感确认 */
export function voiceRecordStart(): void {
  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
}