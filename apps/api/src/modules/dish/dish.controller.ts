/** dish controller：校验入参、调 service、组织响应；不写 try-catch（全局错误中间件兜底）。 */
import type { Request, Response } from "express";
import {
  reviewDishProfileSchema,
  upsertDishProfileSchema,
  upsertStoreDishProfileSchema,
} from "@restaurant/shared";
import { success } from "../../core/response/index.js";
import {
  getBrandProfile,
  getDishFacts,
  getStoreProfile,
  listStoreProfiles,
  reviewBrandProfile,
  upsertBrandProfile,
  upsertStoreProfile,
} from "./dish.service.js";

function audience(req: Request): "CONSUMER" | "STAFF" {
  return req.query.audience === "STAFF" ? "STAFF" : "CONSUMER";
}

// ---------- 品牌层事实（超管） ----------

export async function getBrandProfileHandler(req: Request, res: Response): Promise<void> {
  success(res, await getBrandProfile(String(req.params.goodsId)));
}

export async function upsertBrandProfileHandler(req: Request, res: Response): Promise<void> {
  success(res, await upsertBrandProfile(String(req.params.goodsId), upsertDishProfileSchema.parse(req.body)));
}

export async function reviewBrandProfileHandler(req: Request, res: Response): Promise<void> {
  success(res, await reviewBrandProfile(String(req.params.goodsId), reviewDishProfileSchema.parse(req.body)));
}

/** 事实出口：AI/顾客端消费；未发布返回 data=null，不据此作答。 */
export async function getDishFactsHandler(req: Request, res: Response): Promise<void> {
  success(res, await getDishFacts(String(req.params.goodsId), audience(req)));
}

// ---------- 门店层经营信息（店长本店） ----------

export async function getStoreProfileHandler(req: Request, res: Response): Promise<void> {
  success(res, await getStoreProfile(String(req.params.storeId), String(req.params.goodsId)));
}

export async function upsertStoreProfileHandler(req: Request, res: Response): Promise<void> {
  success(
    res,
    await upsertStoreProfile(
      String(req.params.storeId),
      String(req.params.goodsId),
      upsertStoreDishProfileSchema.parse(req.body),
    ),
  );
}

export async function listStoreProfilesHandler(req: Request, res: Response): Promise<void> {
  const ids = req.query.goodsIds;
  const goodsIds = typeof ids === "string" ? ids.split(",").filter(Boolean) : [];
  success(res, await listStoreProfiles(String(req.params.storeId), goodsIds));
}
