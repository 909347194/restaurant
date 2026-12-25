/**
 * 桌台上菜的触感反馈（不出声、不弹窗，只给「这一下记上了没有」的身体确认）。
 *
 * 后厨门口嘈杂、手机常放在托盘边，手指点完必须立刻有感觉：
 * - `serveMarkedTap`：标记已上——iOS 成功触感，Android 用系统 Confirm 波形，比轻击更「有落点」；
 * - `serveUndoTap`：撤销上菜——轻击一档，避免和上菜混淆；
 * - 任何失败都吞掉：触感是锦上添花，不能让上菜失败。
 */
import * as Haptics from "expo-haptics";
import { Platform } from "react-native";

export function serveMarkedTap(): void {
  const task =
    Platform.OS === "android"
      ? Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Confirm)
      : Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  void task.catch(() => {});
}

export function serveUndoTap(): void {
  const task =
    Platform.OS === "android"
      ? Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Context_Click)
      : Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  void task.catch(() => {});
}
