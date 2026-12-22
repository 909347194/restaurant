import {
  CONSUMER_TEMPLATE_KEYS,
} from "@restaurant/shared/constants";
import type {
  ConsumerTemplateKey,
} from "@restaurant/shared";

/**
 * 业态布局模板注册表（H5 与小程序共用）：
 * - 模板代码随客户壳发布，后台只能从已支持列表选择；
 * - 未识别的值（旧版本/非法配置）统一降级为 QUICK_ORDER，保证顾客端始终可用。
 */
export interface ConsumerTemplateDefinition {
  key: ConsumerTemplateKey;
  /** 菜单页布局：横向分类列表 / 左侧分类栏大图 */
  layout: "quick" | "group";
  /** 菜单页顶部提示条（聚餐模板展示） */
  bannerTitle?: string;
}

export const CONSUMER_TEMPLATE_REGISTRY: Record<ConsumerTemplateKey, ConsumerTemplateDefinition> = {
  QUICK_ORDER: { key: "QUICK_ORDER", layout: "quick" },
  GROUP_DINING: {
    key: "GROUP_DINING",
    layout: "group",
    bannerTitle: "多人聚餐 · 同桌共享购物车",
  },
};

export function resolveTemplateKey(value: string | null | undefined): ConsumerTemplateKey {
  if (value && (CONSUMER_TEMPLATE_KEYS as readonly string[]).includes(value)) {
    return value as ConsumerTemplateKey;
  }
  return "QUICK_ORDER";
}

export function resolveTemplate(value: string | null | undefined): ConsumerTemplateDefinition {
  return CONSUMER_TEMPLATE_REGISTRY[resolveTemplateKey(value)];
}