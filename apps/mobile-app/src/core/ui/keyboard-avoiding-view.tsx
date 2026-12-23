import { KeyboardAvoidingView, type KeyboardAvoidingViewProps } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

/**
 * 全 App 统一的键盘避让容器（iOS / Android 一致）。
 *
 * 依据 Expo 官方键盘处理指南与 RN KeyboardAvoidingView 实现：
 * - SDK 58 / Android 15+ 强制 edge-to-edge 后窗口不再为软键盘 resize，两端都必须显式给 `behavior="padding"`；
 * - RN 的 KAV 用 `frame.y + frame.height` 与键盘 `screenY` 求重叠，而 `frame` 是相对父容器的坐标。
 *   本 App 页面统一包在 `Screen`（SafeAreaView 顶部让出状态栏）里，KAV 上方还有自定义页头，
 *   父容器起点已经下移了 `insets.top`，因此必须把这段屏幕顶部偏移补进 `keyboardVerticalOffset`，
 *   否则 KAV 会少让出整整一个状态栏高度（iOS 表现为输入栏离键盘多出空隙，Android 表现为输入栏被键盘压住一截）。
 *
 * 页头在同一个父容器内，KAV 的 frame.y 已经包含页头高度，无需再额外加页头偏移。
 */
export function ScreenKeyboardAvoidingView({
  keyboardVerticalOffset = 0,
  ...props
}: KeyboardAvoidingViewProps) {
  const insets = useSafeAreaInsets();
  return (
    <KeyboardAvoidingView
      behavior="padding"
      keyboardVerticalOffset={insets.top + keyboardVerticalOffset}
      {...props}
    />
  );
}
