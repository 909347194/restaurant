import { useQuery } from "@tanstack/react-query";
import type { MyProfile, Store } from "@restaurant/shared";

import { http } from "@/src/core/http/client";
import { useSessionStore } from "@/src/core/auth/session.store";

/**
 * 「我的」域接口。
 *
 * 边界（重要，不要"顺手"改成全量员工接口）：
 * - 身份卡（姓名/工号/角色/状态/门店）取自 GET /auth/me；
 * - 本人完整档案（联系方式、证件、紧急联系人、薪酬与发卡）走 GET /employees/me：
 *   服务端零参数，只按登录令牌取本人 id，不能通过改参数看他人——这与 web「我的档案」同一接口；
 * - 后端 GET /employees/:id（任意员工）仍只有员工管理权限（超管）能调，
 *   App 绝不能调它——那等于把全店档案暴露给任何登录员工。
 */
export const profileKeys = {
  stores: ["profile", "stores"] as const,
  myProfile: ["profile", "me"] as const,
};

/** 我的档案（本人只读）：GET /employees/me 零参数、只看自己 */
export function useMyProfile() {
  const status = useSessionStore((state) => state.status);
  return useQuery({
    queryKey: profileKeys.myProfile,
    queryFn: () => http.get<MyProfile>("/employees/me"),
    enabled: status === "authenticated",
    staleTime: 60_000,
  });
}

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
