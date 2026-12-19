import type {
  RbacConfig,
  RbacResetResult,
  RoleCode,
  SetRoleInheritsInput,
  SetRolePermissionsInput,
} from '@restaurant/shared'
import { http } from '@/api/http'

/**
 * 权限配置接口（店外管理端，仅超管可读写）：
 * 运行时有效权限集由后端按「角色直接授权 + 继承边」两张表计算并缓存，
 * 这里的每次写入都会使服务端缓存全量失效，下一个请求立即按新配置准入。
 */
export const permissionApi = {
  config: () => http.get<RbacConfig>('/rbac/config'),
  setRolePermissions: (role: RoleCode, input: SetRolePermissionsInput) =>
    http.put<{ role: RoleCode; permissions: string[]; count: number }>(
      `/rbac/roles/${role}/permissions`,
      input,
    ),
  setRoleInherits: (role: RoleCode, input: SetRoleInheritsInput) =>
    http.put<{ role: RoleCode; parents: RoleCode[] }>(`/rbac/roles/${role}/inherits`, input),
  reset: () => http.post<RbacResetResult>('/rbac/reset'),
}
