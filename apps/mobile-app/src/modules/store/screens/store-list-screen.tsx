import { useCallback } from "react";
import { FlatList, Pressable, View } from "react-native";
import { router } from "expo-router";
import { ChevronRight, MapPin, Store as StoreIcon } from "lucide-react-native";
import type { Store } from "@restaurant/shared";

import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { InlineError } from "@/src/core/ui/inline-error";
import { LoadingState } from "@/src/core/ui/loading";
import { Screen } from "@/src/core/ui/screen";
import { appRefreshControl } from "@/src/core/ui/refresh-control";
import { useRefreshOnFocus } from "@/src/core/query/use-refresh-on-focus";
import { useMyStores } from "@/src/modules/profile/api";
import { readableError } from "@/src/modules/pos/lib/format";
import { cn } from "@/lib/utils";

/**
 * 总部视角 · 门店 Tab（全部门店列表）。
 *
 * 门店员工的门店 Tab 是「本店现场大盘」；总部账号不绑单店，门店 Tab 改为全部门店清单：
 * - 数据：GET /store/stores（后端按数据范围过滤，总部职能域拿全部可见门店；财务白名单时只拿白名单）；
 * - 点门店 → `/pos/tables?storeId=…` 进店查看现场（复用现场大盘，总部只读，写操作仍由 POS 权限门控）。
 */
const STATUS_META: Record<string, { label: string; className: string }> = {
  ACTIVE: { label: "营业中", className: "bg-primary/10 text-primary" },
  DISABLED: { label: "已停用", className: "bg-muted text-muted-foreground" },
};

export function StoreListScreen() {
  const query = useMyStores();
  const stores = query.data ?? [];
  const activeCount = stores.filter((store) => store.status === "ACTIVE").length;

  const onRefresh = useCallback(async () => {
    await query.refetch();
  }, [query.refetch]);

  useRefreshOnFocus(query.refetch);

  const renderItem = ({ item }: { item: Store }) => {
    const status = STATUS_META[item.status] ?? STATUS_META.DISABLED!;
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`进入${item.name}`}
        onPress={() =>
          router.push({ pathname: "/pos/tables", params: { storeId: item.id, name: item.name } })
        }
        className="active:bg-accent flex-row items-center gap-3 rounded-2xl px-2 py-3"
      >
        <View className="bg-accent h-11 w-11 items-center justify-center rounded-2xl">
          <Icon as={StoreIcon} size={20} className="text-primary" />
        </View>
        <View className="flex-1">
          <View className="flex-row items-center gap-2">
            <Text className="text-foreground flex-1 text-[15.5px] font-semibold" numberOfLines={1}>
              {item.name}
            </Text>
            <View className={cn("rounded-full px-2 py-0.5", status.className)}>
              <Text className="text-[10px] font-semibold">{status.label}</Text>
            </View>
          </View>
          <View className="mt-1 flex-row items-center gap-1">
            <Icon as={MapPin} size={12} className="text-muted-foreground" />
            <Text className="text-muted-foreground flex-1 text-[12px]" numberOfLines={1}>
              {item.address || "未填写地址"}
            </Text>
          </View>
        </View>
        <Icon as={ChevronRight} size={16} className="text-muted-foreground" />
      </Pressable>
    );
  };

  return (
    <Screen edges={["top", "left", "right"]} className="bg-background">
      <View className="px-5 pb-2 pt-3">
        <Text className="text-foreground text-[28px] font-bold">门店</Text>
        <Text className="text-muted-foreground mt-1 text-[13px]">
          {query.data
            ? `共 ${stores.length} 家门店${activeCount !== stores.length ? ` · ${activeCount} 家营业中` : ""} · 点店查看现场`
            : "全部门店 · 按数据范围展示"}
        </Text>
      </View>

      {query.isLoading && !query.data ? (
        <LoadingState label="正在加载门店…" className="flex-1" />
      ) : query.isError && !query.data ? (
        <View className="flex-1 items-center justify-center px-6 pb-24">
          <InlineError message={readableError(query.error, "门店加载失败")} className="w-full" />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="重新加载门店"
            onPress={() => void query.refetch()}
            className="bg-primary mt-4 rounded-full px-5 py-2.5 active:opacity-85"
          >
            <Text className="text-primary-foreground text-[14px] font-semibold">重新加载</Text>
          </Pressable>
        </View>
      ) : (
        <FlatList
          data={stores}
          keyExtractor={(item) => item.id}
          renderItem={renderItem}
          className="flex-1"
          contentContainerStyle={{
            flexGrow: 1,
            paddingHorizontal: 12,
            paddingTop: 4,
            paddingBottom: 112,
            width: "100%",
            maxWidth: 720,
            alignSelf: "center",
          }}
          showsVerticalScrollIndicator={false}
          refreshControl={appRefreshControl(query.isRefetching, () => void onRefresh())}
          ItemSeparatorComponent={() => <View className="bg-border/60 ml-[58px] h-px" />}
          ListEmptyComponent={
            <View className="flex-1 items-center justify-center px-8 py-16">
              <View className="bg-accent h-16 w-16 items-center justify-center rounded-3xl">
                <Icon as={StoreIcon} size={28} className="text-primary" />
              </View>
              <Text className="text-foreground mt-4 text-[17px] font-bold">暂无可见门店</Text>
              <Text className="text-muted-foreground mt-1.5 text-center text-[13px] leading-5">
                当前账号的数据范围内还没有门店；门店由管理员在管理后台创建后自动出现在这里。
              </Text>
            </View>
          }
        />
      )}
    </Screen>
  );
}