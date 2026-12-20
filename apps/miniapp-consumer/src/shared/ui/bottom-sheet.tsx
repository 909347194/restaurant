import type { PropsWithChildren } from "react";

import { ScrollView, Text, View } from "@tarojs/components";

interface BottomSheetProps extends PropsWithChildren {
  open: boolean;
  title?: string;
  onClose: () => void;
}

/** 底部弹层：遮罩 + 圆角面板；内部滚动交给 ScrollView，避免长规格列表撑破视口 */
export function BottomSheet({ open, title, onClose, children }: BottomSheetProps) {
  if (!open) return null;

  return (
    <View
      className="fixed inset-0 z-50 flex flex-col justify-end bg-black/45"
      onClick={onClose}
    >
      <View
        className="max-h-[88vh] overflow-hidden rounded-t-[28px] bg-[var(--c-surface)]"
        onClick={(event) => {
          event.stopPropagation?.();
        }}
      >
        {title ? (
          <View className="flex items-center justify-between border-b border-[var(--c-border)] px-5 py-3.5">
            <Text className="text-[16px] font-semibold text-[var(--c-text)]">{title}</Text>
            <View className="c-press flex h-8 w-8 items-center justify-center rounded-full bg-[var(--c-surface-2)]" onClick={onClose}>
              <Text className="text-[16px] text-[var(--c-muted)]">×</Text>
            </View>
          </View>
        ) : null}
        <ScrollView scrollY className="max-h-[80vh]">
          {children}
        </ScrollView>
      </View>
    </View>
  );
}