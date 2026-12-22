import { useLocalSearchParams } from "expo-router";

import { StoreOverviewScreen } from "@/src/modules/pos/screens/store-overview-screen";

/**
 * 门店现场（栈页）：
 * - 门店员工从工作台「门店现场」进入：不传 storeId，取账号所属门店；
 * - 总部从门店列表点店进入：带 storeId（只读巡检，写操作仍由 POS 权限隐藏）。
 */
export default function StoreTablesRoute() {
  const params = useLocalSearchParams<{ storeId?: string | string[] }>();
  const raw = Array.isArray(params.storeId) ? params.storeId[0] : params.storeId;
  const storeId = typeof raw === "string" && raw.length > 0 ? raw : null;
  return <StoreOverviewScreen storeId={storeId} />;
}
