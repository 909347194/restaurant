import { useEffect, useState } from "react";
import { Keyboard, Platform } from "react-native";

/**
 * 软键盘是否可见（iOS 用 willShow/willHide 跟手动画同步，Android 用 didShow/didHide）。
 *
 * 用途：键盘弹出后键盘本身已经覆盖底部安全区 / 悬浮 Tab 栏，页面里所有「给安全区 / 底栏让位」
 * 的底部留白必须同步收掉，否则输入栏会被垫高出一段空隙（iOS 约 34pt 安全区 + 底栏预留可达 100pt），
 * 或悬浮底栏被键盘顶到输入栏上方遮挡内容。
 */
export function useKeyboardVisible(): boolean {
  const [visible, setVisible] = useState(() => Keyboard.isVisible());

  useEffect(() => {
    const showEvent = Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const hideEvent = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";
    const showSub = Keyboard.addListener(showEvent, () => setVisible(true));
    const hideSub = Keyboard.addListener(hideEvent, () => setVisible(false));
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  return visible;
}
