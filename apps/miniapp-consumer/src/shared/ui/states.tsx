import { Text, View } from "@tarojs/components";

interface LoadingViewProps {
  text?: string;
  className?: string;
}

export function LoadingView({ text = "加载中…", className = "" }: LoadingViewProps) {
  return (
    <View className={`flex flex-col items-center justify-center px-4 py-16 text-center ${className}`}>
      <View className="h-10 w-10 rounded-full border-4 border-[var(--c-primary-weak)] border-t-[var(--c-primary)] animate-spin" />
      <Text className="mt-4 text-[13px] text-[var(--c-muted)]">{text}</Text>
    </View>
  );
}

interface StateViewProps {
  title: string;
  message?: string;
  actionLabel?: string;
  onAction?: () => void;
  secondaryLabel?: string;
  onSecondary?: () => void;
  className?: string;
}

/** 空态/错误态共用的居中卡片视图 */
function StateView({
  title,
  message,
  actionLabel,
  onAction,
  secondaryLabel,
  onSecondary,
  className = "",
}: StateViewProps) {
  return (
    <View className={`flex flex-col items-center px-6 py-16 text-center ${className}`}>
      <View className="flex h-16 w-16 items-center justify-center rounded-full bg-[var(--c-surface-2)] text-[24px] text-[var(--c-muted)]">
        <Text>!</Text>
      </View>
      <Text className="mt-4 text-[16px] font-semibold text-[var(--c-text)]">{title}</Text>
      {message ? (
        <Text className="mt-1.5 text-[13px] leading-relaxed text-[var(--c-muted)]">{message}</Text>
      ) : null}
      {actionLabel && onAction ? (
        <View
          className="c-press mt-6 rounded-full bg-[var(--c-primary)] px-6 py-2.5"
          onClick={onAction}
        >
          <Text className="text-[14px] font-semibold text-[var(--c-on-primary)]">{actionLabel}</Text>
        </View>
      ) : null}
      {secondaryLabel && onSecondary ? (
        <View
          className="c-press mt-3 rounded-full bg-[var(--c-surface)] px-6 py-2.5 shadow-sm"
          onClick={onSecondary}
        >
          <Text className="text-[13px] font-medium text-[var(--c-text)]">{secondaryLabel}</Text>
        </View>
      ) : null}
    </View>
  );
}

export function ErrorView(props: StateViewProps) {
  return <StateView {...props} />;
}

export function EmptyView(props: StateViewProps) {
  return <StateView {...props} />;
}