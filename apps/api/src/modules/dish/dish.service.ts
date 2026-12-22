/**
 * 菜品档案业务逻辑：分级维护 + 事实发布。
 *
 * 权限分层（route 管功能权限，service 管数据范围）：
 * - 品牌层事实：route 挂 STORE_CONFIG_WRITE（仅超管），全网一份；
 * - 门店层经营：route 挂 MENU_STORE_WRITE，service 用 resolveStoreScope + assertStoreInScope 锁本店，
 *   店长只能改本店，超管可跨店（其 scope 本就是全店）。
 *
 * 防幻觉：事实出口只返回审核发布后的投影；未发布/无档案返回 null。
 * 价格与上下架不在此模块——仍是 store_goods 的业务接口，静态档案不冒充实时库存。
 */
import {
  ERROR_CODES,
  PERMISSIONS,
  projectDishFacts,
  type DishFactsView,
  type DishProfile,
  type DishFactAudience,
  type ReviewDishProfileInput,
  type StoreDishProfile,
  type UpsertDishProfileInput,
  type UpsertStoreDishProfileInput,
} from "@restaurant/shared";
import { BusinessError } from "../../core/errors/business.error.js";
import { assertStoreMenuWriteSource } from "../../core/auth/token-source.js";
import { getContext } from "../../core/context/als.js";
import {
  assertPermission,
  assertStoreInScope,
  requireWritable,
  resolveStoreScope,
} from "../store/store.scope.js";
import { goodsRepo } from "../store/store.repo.js";
import { dishRepo } from "./dish.repo.js";

function operatorId(): string | null {
  return getContext().userId ?? null;
}

function notFound(entity: string): never {
  throw new BusinessError(ERROR_CODES.NOT_FOUND, `${entity}不存在`, 404);
}

async function assertGoodsExists(goodsId: string): Promise<void> {
  if (!(await goodsRepo.findById(goodsId))) notFound("菜品");
}

// ---------- 品牌层事实（超管全网维护） ----------

/** 读取品牌层档案原文（含草稿/AI 草稿，供管理端编辑；AI/顾客不得消费此接口）。 */
export async function getBrandProfile(goodsId: string): Promise<DishProfile | null> {
  await assertGoodsExists(goodsId);
  return dishRepo.findBrand(goodsId);
}

/** 写入品牌层档案：保存即回到草稿，必须显式提交审核 + 审核发布才成为事实。 */
export async function upsertBrandProfile(
  goodsId: string,
  input: UpsertDishProfileInput,
): Promise<DishProfile> {
  await assertGoodsExists(goodsId);
  return dishRepo.upsertBrand(goodsId, input, operatorId());
}

/**
 * 推进审核状态机：
 * - DRAFT→PENDING 提交审核；PENDING→PUBLISHED 审核发布；PUBLISHED/任意→DRAFT 打回。
 * 本接口由 route 限定超管；service 再以 assertPermission 兜底，防止路由漏挂。
 */
export async function reviewBrandProfile(
  goodsId: string,
  input: ReviewDishProfileInput,
): Promise<DishProfile> {
  assertPermission("无菜品档案审核权限", PERMISSIONS.STORE_CONFIG_WRITE);
  const current = await dishRepo.findBrand(goodsId);
  if (!current) notFound("菜品档案");
  if (input.status === "PENDING" && current.reviewStatus === "PUBLISHED") {
    throw new BusinessError(ERROR_CODES.CONFLICT, "已发布档案需先打回草稿再提交审核", 409);
  }
  const updated = await dishRepo.setBrandReview(goodsId, input.status, operatorId());
  if (!updated) notFound("菜品档案");
  return updated;
}

/**
 * 事实视图：AI/顾客端唯一可用的档案出口。
 * 未发布 / 无档案返回 null——调用方据此不引用档案作答，杜绝拿草稿当事实。
 */
export async function getDishFacts(
  goodsId: string,
  audience: DishFactAudience = "CONSUMER",
): Promise<DishFactsView | null> {
  await assertGoodsExists(goodsId);
  return projectDishFacts(await dishRepo.findBrand(goodsId), audience);
}

// ---------- 门店层经营信息（店长本店维护） ----------

/** 读取门店层经营信息：读也按数据范围，越店 403。 */
export async function getStoreProfile(storeId: string, goodsId: string): Promise<StoreDishProfile | null> {
  const scope = await resolveStoreScope();
  assertStoreInScope(scope, storeId);
  await assertGoodsExists(goodsId);
  return dishRepo.findStore(storeId, goodsId);
}

/** 写入门店层经营信息：锁本店 + 写权限，数据范围由 service 强制。 */
export async function upsertStoreProfile(
  storeId: string,
  goodsId: string,
  input: UpsertStoreDishProfileInput,
): Promise<StoreDishProfile> {
  const scope = await resolveStoreScope();
  requireWritable(scope);
  assertStoreInScope(scope, storeId);
  assertPermission("无门店菜品经营维护权限", PERMISSIONS.MENU_STORE_WRITE);
  // 来源硬拦：门店经营档案只允许超管或桌面端设备凭证（web 登录令牌 403），与路由门槛互为兜底。
  assertStoreMenuWriteSource();
  await assertGoodsExists(goodsId);
  return dishRepo.upsertStore(storeId, goodsId, input, operatorId());
}

/**
 * 批量读门店层经营信息（供店长工作台列表）：先校验门店在范围内，再按 goodsIds 过滤。
 */
export async function listStoreProfiles(
  storeId: string,
  goodsIds: string[],
): Promise<StoreDishProfile[]> {
  const scope = await resolveStoreScope();
  assertStoreInScope(scope, storeId);
  return dishRepo.listStoreByGoods(storeId, goodsIds);
}
