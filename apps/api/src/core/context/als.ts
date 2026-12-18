import { AsyncLocalStorage } from "node:async_hooks";
import type { RoleCode } from "@restaurant/shared";

/**
 * ALS 请求上下文：requestId / userId / identityType / storeId / roles / permissions。
 * 全系统身份单一来源——Agent 工具、HTTP、BullMQ worker 共用；service 不碰 req/res。
 * JWT 只装身份不装权限；roles/permissions 由服务端按身份查表后注入（架构 7.3）。
 */
export interface RequestContext {
  requestId: string;
  userId?: string;
  identityType?: "customer" | "employee";
  storeId?: string;
  roles?: RoleCode[];
  permissions?: Set<string>;
  /** 是否仍在使用初始密码（后端硬拦业务接口用，防止绕过前端守卫） */
  mustChangePassword?: boolean;
}

export const als = new AsyncLocalStorage<RequestContext>();

export function getContext(): RequestContext {
  return als.getStore() ?? { requestId: "no-context" };
}
