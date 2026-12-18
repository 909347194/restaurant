import { z } from "zod";
import { ROLE_CODES, type RoleCode } from "../constants/roles.js";

/** 员工登录入参（前端表单校验与后端入参校验共用同一份规则） */
export const loginSchema = z.object({
  username: z.string().trim().min(1, "请输入账号").max(64),
  password: z.string().min(6, "密码至少 6 位").max(64),
});
export type LoginInput = z.infer<typeof loginSchema>;

/** 登录态用户信息（身份与角色，接口 /auth/me 返回） */
export interface AuthUser {
  id: string;
  name: string;
  roles: RoleCode[];
}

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

/** 权限码（后端按角色下发，前端只消费） */
export type PermissionCode = string;

/** 运行时校验：角色编码必须属于 7 个角色之一 */
export const roleCodeSchema = z.enum(
  Object.values(ROLE_CODES) as [RoleCode, ...RoleCode[]],
);
