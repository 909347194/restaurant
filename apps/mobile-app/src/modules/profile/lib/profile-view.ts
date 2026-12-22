import {
  ROLE_LABELS,
  isHqRole,
  maskBankCardNo,
  maskIdCardNo,
  type MyProfile,
  type RoleCode,
} from "@restaurant/shared";

/**
 * 「我的档案」纯展示逻辑（不依赖 React Native，node 环境可直接单测）。
 * 字段口径与 web「我的档案」一致：本人只读、空值统一「未填写」；
 * 额外考虑手机屏幕暴露风险：证件号 / 工资卡号 / 月薪默认打码，点页头眼睛再显示明文。
 */
export const PROFILE_GENDER_TEXT: Record<MyProfile["gender"], string> = {
  MALE: "男",
  FEMALE: "女",
  UNKNOWN: "未填写",
};

export const PROFILE_STATUS_TEXT: Record<MyProfile["status"], string> = {
  ACTIVE: "在职",
  DISABLED: "已停用",
  CANCELLED: "已注销",
};

/** 归属：总部职能不绑定门店；无门店＝未分配；否则显示门店名 */
export function affiliationText(
  profile: Pick<MyProfile, "roles" | "storeId">,
  storeName: string | null,
): string {
  if (profile.roles.some((role) => isHqRole(role))) return "总部职能（不绑定门店）";
  if (!profile.storeId) return "未分配门店";
  return storeName ?? "—";
}

export function roleText(roles: readonly RoleCode[]): string {
  return roles.map((role) => ROLE_LABELS[role] ?? role).join(" · ") || "—";
}

/** 空值统一「未填写」；非空且未点「显示」时按传入 masker 打码 */
export function sensitiveText(
  value: string | null | undefined,
  masker: (raw: string) => string,
  revealed: boolean,
): string {
  if (!value || value.trim().length === 0) return "未填写";
  return revealed ? value : masker(value);
}

export function idCardText(value: string | null | undefined, revealed: boolean): string {
  return sensitiveText(value, maskIdCardNo, revealed);
}

export function bankCardText(value: string | null | undefined, revealed: boolean): string {
  return sensitiveText(value, maskBankCardNo, revealed);
}

/** 月薪：未点「显示」时只显示打码占位，不透露数量级 */
export function salaryText(monthlySalary: number, revealed: boolean): string {
  if (!revealed) return "¥ ••••";
  return `¥${monthlySalary.toFixed(2)}`;
}

/** 普通文本：空值「未填写」 */
export function plainText(value: string | null | undefined): string {
  return value && value.trim().length > 0 ? value : "未填写";
}
