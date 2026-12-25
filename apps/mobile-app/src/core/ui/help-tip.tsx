import { useCallback, useRef, useState } from "react";
import { Modal, Pressable, View, useWindowDimensions, type ViewInstance } from "react-native";
import { CircleHelp, X } from "lucide-react-native";

import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";

export interface HelpTipProps {
  /** 气泡标题（简短，如「定位打卡说明」） */
  title: string;
  /** 参数/规则解释正文：默认收起，点按或长按小图标才显示 */
  text: string;
  /** 无障碍朗读用的入口说明 */
  accessibilityLabel?: string;
}

interface AnchorRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * 参数说明小图标（类似 ArcGIS Pro 工具参数旁的 ⓘ）：
 * 默认只占一个 24px 的图标位，点按或长按后在图标下方/上方弹出说明气泡，点空白或关闭即收起。
 * 用 Modal 承载气泡，避免被页面 ScrollView 裁剪或压到其它卡片下面。
 */
export function HelpTip({ title, text, accessibilityLabel = "查看说明" }: HelpTipProps) {
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const triggerRef = useRef<ViewInstance>(null);
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<AnchorRect | null>(null);
  const [bubbleHeight, setBubbleHeight] = useState(0);

  const close = useCallback(() => setOpen(false), []);

  const show = useCallback(() => {
    const fallback = (): AnchorRect => ({
      x: Math.max(16, windowWidth - 52),
      y: 120,
      width: 24,
      height: 24,
    });
    const node = triggerRef.current;
    if (!node) {
      setAnchor(fallback());
      setOpen(true);
      return;
    }
    node.measureInWindow((x, y, width, height) => {
      setAnchor({ x, y, width, height });
      setOpen(true);
    });
  }, [windowWidth]);

  const bubbleWidth = Math.min(300, Math.max(220, windowWidth - 32));
  const estimatedHeight = bubbleHeight || 150;
  let left = 16;
  let top = 120;
  if (anchor) {
    left = anchor.x + anchor.width / 2 - bubbleWidth / 2;
    left = Math.max(16, Math.min(left, windowWidth - bubbleWidth - 16));
    top = anchor.y + anchor.height + 8;
    // 靠近屏幕底部时放到图标上方，避免气泡被屏幕裁掉
    if (top + estimatedHeight > windowHeight - 24) {
      top = Math.max(24, anchor.y - estimatedHeight - 8);
    }
  }

  return (
    <>
      <View ref={triggerRef} collapsable={false}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={accessibilityLabel}
          accessibilityHint="点按或长按查看说明"
          hitSlop={10}
          onPress={show}
          onLongPress={show}
          delayLongPress={300}
          className="h-6 w-6 items-center justify-center rounded-full active:bg-accent"
        >
          <Icon as={CircleHelp} size={16} className="text-muted-foreground" />
        </Pressable>
      </View>

      <Modal
        visible={open}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={close}
      >
        <View className="flex-1">
          <Pressable
            className="absolute inset-0 bg-black/10"
            accessibilityRole="button"
            accessibilityLabel="关闭说明"
            onPress={close}
          />
          <View
            className="border-border bg-card rounded-2xl border p-3"
            style={{
              position: "absolute",
              left,
              top,
              width: bubbleWidth,
              shadowColor: "#000",
              shadowOpacity: 0.18,
              shadowRadius: 12,
              shadowOffset: { width: 0, height: 4 },
              elevation: 8,
            }}
            onLayout={(event) => {
              const next = Math.round(event.nativeEvent.layout.height);
              if (next > 0 && next !== bubbleHeight) setBubbleHeight(next);
            }}
          >
            <View className="flex-row items-center justify-between gap-2">
              <Text className="text-foreground flex-1 text-[13px] font-semibold">{title}</Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="关闭说明"
                hitSlop={8}
                onPress={close}
                className="h-5 w-5 items-center justify-center rounded-full active:bg-accent"
              >
                <Icon as={X} size={13} className="text-muted-foreground" />
              </Pressable>
            </View>
            <Text className="text-muted-foreground mt-1.5 text-[12px] leading-5">{text}</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="知道了"
              hitSlop={8}
              onPress={close}
              className="mt-2 self-end px-1 py-0.5 active:opacity-70"
            >
              <Text className="text-primary text-[12px] font-semibold">知道了</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </>
  );
}