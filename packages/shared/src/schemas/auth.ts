import { z } from "zod";
import { EMPLOYEE_STATUSES } from "../constants/employee.js";
import { employeeNoSchema, roleCodeSchema } from "./employee.js";

/**
 * 员工登录入参：工号 + 密码（前端表单校验与后端入参校验共用同一份规则）。
 * 登录不暴露密码策略细节，只做非空校验；策略校验在创建/改密时用 passwordPolicySchema。
 */
export const loginSchema = z.object({
  employeeNo: employeeNoSchema,
  password: z.string().min(1, "请输入密码").max(64),
});
export type LoginInput = z.infer<typeof loginSchema>;

/**
 * 登录态用户信息（/auth/login、/auth/me 返回）：只含身份与权限判断所需字段，
 * 不含薪资、工资卡等敏感档案信息。
 */
export const authUserSchema = z.object({
  id: z.string(),
  employeeNo: employeeNoSchema,
  name: z.string(),
  phone: z.string(),
  roles: z.array(roleCodeSchema),
  /** 有效权限集（功能权限码，服务端按配置表计算）。可选以兼容尚未切换的客户端；web-management 据此渲染菜单与守卫。 */
  permissions: z.array(z.string()).optional(),
  storeId: z.string().nullable(),
  /** 组织节点归属（业态/区域/门店），storeId 为空时按此节点子树定数据范围 */
  orgUnitId: z.string().uuid().nullable(),
  /** 财务专属可见门店白名单；空表示全店。随登录态注入，改动后刷新/重新登录即时生效 */
  scopeStoreIds: z.array(z.string()),
  status: z.enum(EMPLOYEE_STATUSES),
  mustChangePassword: z.boolean(),
});
export type AuthUser = z.infer<typeof authUserSchema>;

/**
 * 登录 / 刷新成功返回的令牌负载。
 * 注意：refresh token 只通过 HttpOnly Cookie 下发，绝不出现在响应体里，前端也不落地存储。
 */
export interface AccessTokenPayload {
  accessToken: string;
}

/** 登录响应：access token + 当前用户 */
export interface LoginResult extends AccessTokenPayload {
  user: AuthUser;
}

// 权限码类型 PermissionCode 由 constants/rbac.ts 统一定义并导出（真实联合类型），此处不再重复声明。
