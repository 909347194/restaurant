import { EmptyState, Spinner } from "@restaurant/ui-react";
import { Text, View } from "@tarojs/components";

interface LoadingViewProps {
  text?: string;
  className?: string;
}

export function LoadingView({ text = "加载中…", className = "" }: LoadingViewProps) {
  return (
    <View className={`flex flex-col items-center justify-center px-4 py-16 text-center ${className}`}>
      <Spinner />
      <Text className="mt-4 text-[26rpx] text-muted-foreground">{text}</Text>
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

export function ErrorView({
  title,
  message,
  actionLabel,
  onAction,
  secondaryLabel,
  onSecondary,
  className = "",
}: StateViewProps) {
  return (
    <EmptyState
      title={title}
      description={message}
      actionLabel={actionLabel}
      onAction={onAction}
      secondaryLabel={secondaryLabel}
      onSecondary={onSecondary}
      className={className}
    />
  );
}

export function EmptyView(props: StateViewProps) {
  return <ErrorView {...props} />;
}
