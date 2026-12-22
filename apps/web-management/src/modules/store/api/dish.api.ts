/**
 * 菜品档案接口（品牌层，超管全网维护）。
 * 事实出口 getFacts 供管理端预览"已发布事实"，AI/顾客端走同一后端出口。
 */
import type {
  DishFactsView,
  DishProfile,
  ReviewDishProfileInput,
  UpsertDishProfileInput,
} from '@restaurant/shared'
import { http } from '@/api/http'

export const dishApi = {
  /** 读取档案原文（含草稿/AI 草稿，供编辑） */
  brandProfile: (goodsId: string) => http.get<DishProfile | null>(`/dishes/goods/${goodsId}/profile`),
  /** 保存档案：保存即回草稿，需再提交审核/发布 */
  saveBrandProfile: (goodsId: string, input: UpsertDishProfileInput) =>
    http.put<DishProfile>(`/dishes/goods/${goodsId}/profile`, input),
  /** 推进审核状态（提交/发布/打回） */
  reviewBrandProfile: (goodsId: string, input: ReviewDishProfileInput) =>
    http.post<DishProfile>(`/dishes/goods/${goodsId}/review`, input),
  /** 已发布事实预览（未发布返回 null） */
  facts: (goodsId: string, audience: 'CONSUMER' | 'STAFF' = 'CONSUMER') =>
    http.get<DishFactsView | null>(`/dishes/goods/${goodsId}/facts`, { params: { audience } }),
}
