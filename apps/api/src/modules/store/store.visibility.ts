/**
 * 菜品售卖资格判定（方案 C：默认全网可见 + 按组织节点的白名单授权）。
 * - 授权挂在 org_units 上，门店经 org_closure 继承祖先授权；
 * - ALL：全网可见；PARTIAL：命中授权节点（含其子树门店）才可见；
 * - 一期只做白名单，不做排除模式（业务上无此场景）。
 * - 一次请求构建一次上下文，批量判定 O(1)，不为每道菜查库。
 *
 * 关键：资格是「持续约束」而非「上架时一次性校验」。
 * 所有改变 store_goods.status 的入口都必须经过 isGoodsSellableByStore。
 */
import { goodsScopeRepo, orgUnitRepo, storeRepo } from "./store.repo.js";

export interface StoreVisibilityContext {
  /** PARTIAL 菜品中，命中本店或祖先节点授权的 goodsId 集合 */
  authorizedGoodsIds: Set<string>;
}

/** 为某门店构建可见性上下文（门店不存在时返回空上下文，视为 PARTIAL 全部不可见） */
export async function buildStoreVisibilityContext(storeId: string): Promise<StoreVisibilityContext> {
  const store = await storeRepo.findById(storeId);
  if (!store) return { authorizedGoodsIds: new Set() };

  const ancestorIds = await orgUnitRepo.ancestorIds(store.orgUnitId);
  const scopes = await goodsScopeRepo.listByOrgUnits(ancestorIds);
  return { authorizedGoodsIds: new Set(scopes.map((scope) => scope.goodsId)) };
}

/** 判定菜品对该门店是否分发可见 */
export function isGoodsVisibleToStore(
  ctx: StoreVisibilityContext,
  goods: { id: string; distributionScope: string },
): boolean {
  if (goods.distributionScope === "ALL") return true;
  return ctx.authorizedGoodsIds.has(goods.id);
}

/**
 * 统一售卖资格：品牌层启用 + 分发可见。
 * 上架与重新上架都必须过这一关，避免品牌停用或授权撤销后被绕过。
 */
export function isGoodsSellableByStore(
  ctx: StoreVisibilityContext,
  goods: { id: string; distributionScope: string; status: string },
): boolean {
  return goods.status === "ENABLED" && isGoodsVisibleToStore(ctx, goods);
}

