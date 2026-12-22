import type { ComponentPropsWithoutRef, ReactNode } from "react";

import { ScrollView, Text, View } from "@tarojs/components";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "../../lib/utils";

const sheetPanelVariants = cva("overflow-hidden border-border bg-card text-card-foreground", {
  variants: {
    side: {
      bottom: "max-h-[88vh] rounded-t-[48rpx] border-t",
      right: "flex h-full w-[78vw] flex-col rounded-l-[48rpx] border-l",
    },
  },
  defaultVariants: {
    side: "bottom",
  },
});

export interface SheetProps extends VariantProps<typeof sheetPanelVariants> {
  open: boolean;
  title?: ReactNode;
  description?: ReactNode;
  footer?: ReactNode;
  onClose?: () => void;
  onOpenChange?: (open: boolean) => void;
  className?: string;
  contentClassName?: string;
  children?: ReactNode;
}

type ViewProps = ComponentPropsWithoutRef<typeof View>;

/** 弹层：遮罩 + 圆角面板（默认底部弹出，可选右侧）；内容区用 ScrollView，避免长列表撑破视口 */
export function Sheet({
  open,
  side,
  title,
  description,
  footer,
  onClose,
  onOpenChange,
  className,
  contentClassName,
  children,
}: SheetProps) {
  if (!open) return null;

  const handleClose = () => {
    onClose?.();
    onOpenChange?.(false);
  };

  return (
    <View
      className={cn(
        "fixed inset-0 z-50 flex bg-[rgba(26,20,15,0.5)]",
        side === "right" ? "flex-row justify-end" : "flex-col justify-end",
        className,
      )}
      onClick={handleClose}
    >
      <View
        className={cn(sheetPanelVariants({ side }), contentClassName)}
        onClick={(event) => {
          event.stopPropagation?.();
        }}
      >
        <SheetHeader>
          <View className="min-w-0 flex-1">
            {title ? (
              typeof title === "string" || typeof title === "number" ? (
                <Text className="c-serif text-[36rpx] font-semibold text-card-foreground">{title}</Text>
              ) : (
                title
              )
            ) : null}
            {description ? (
              typeof description === "string" || typeof description === "number" ? (
                <Text className="mt-1 block text-[24rpx] text-muted-foreground">{description}</Text>
              ) : (
                description
              )
            ) : null}
          </View>
          <View
            className="c-press c-hit flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-border bg-transparent text-muted-foreground"
            aria-label="关闭"
            onClick={handleClose}
          >
            <Text className="text-[32rpx] leading-none text-muted-foreground">×</Text>
          </View>
        </SheetHeader>
        <ScrollView
          scrollY
          className={cn(
            side === "right" ? "min-h-0 flex-1" : "max-h-[80vh]",
            side !== "right" && !footer && "c-safe-bottom",
            contentClassName,
          )}
        >
          {children}
        </ScrollView>
        {footer ? (
          <View className="border-t border-border px-5 py-3 pb-[calc(24rpx+env(safe-area-inset-bottom))]">
            {footer}
          </View>
        ) : null}
      </View>
    </View>
  );
}

export interface SheetHeaderProps extends Omit<ViewProps, "title"> {
  children?: ReactNode;
}

export function SheetHeader({ className, ...props }: SheetHeaderProps) {
  return <View {...props} className={cn("flex items-start justify-between gap-3 border-b border-border px-5 py-3.5", className)} />;
}

export function SheetTitle({ className, children, ...props }: ViewProps) {
  return (
    <View {...props} className={cn("text-[32rpx] font-semibold text-card-foreground", className)}>
      {typeof children === "string" || typeof children === "number" ? <Text>{children}</Text> : children}
    </View>
  );
}

export function SheetDescription({ className, children, ...props }: ViewProps) {
  return (
    <View {...props} className={cn("mt-1 text-[24rpx] text-muted-foreground", className)}>
      {typeof children === "string" || typeof children === "number" ? <Text>{children}</Text> : children}
    </View>
  );
}

export function SheetFooter({ className, ...props }: ViewProps) {
  return <View {...props} className={cn("border-t border-border px-5 py-3 pb-[calc(24rpx+env(safe-area-inset-bottom))]", className)} />;
}
