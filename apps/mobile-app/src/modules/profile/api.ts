import { useQuery } from "@tanstack/react-query";
import type { Store } from "@restaurant/shared";

import { http } from "@/src/core/http/client";
import { useSessionStore } from "@/src/core/auth/session.store";

/**
 * 「我的」域接口。
 *
 * 现状说明（重要，不要"顺手"改成全量员工接口）：
 * 后端 GET /employees/:id 只有员工管理权限（超管）能调，返回含薪资、工资卡等敏感档案。
 * App 端的「个人信息」只能消费 GET /auth/me 的身份字段 + 门店名称，
 * 绝不能为了"页面好看"去调员工管理接口——那等于把全店档案暴露给任何登录员工。
 */
export const profileKeys = {
  stores: ["profile", "stores"] as const,
};

/** 当前账号可见门店（后端按数据范围过滤，跨店角色会返回多店） */
export function useMyStores() {
  const status = useSessionStore((state) => state.status);
  return useQuery({
    queryKey: profileKeys.stores,
    queryFn: () => http.get<Store[]>("/store/stores"),
    enabled: status === "authenticated",
    staleTime: 5 * 60_000,
  });
}

export function useStoreName(storeId: string | null): string {
  const { data } = useMyStores();
  if (!storeId) return "总部/未绑定门店";
  const store = data?.find((item) => item.id === storeId);
  return store?.name ?? "—";
}
