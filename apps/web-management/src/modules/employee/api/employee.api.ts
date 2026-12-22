import type {
  CreateEmployeeInput,
  EmployeeListItem,
  EmployeePermissions,
  EmployeeProfile,
  ListEmployeesQuery,
  MyProfile,
  PageData,
  PayrollRosterItem,
  PayrollRosterQuery,
  SetEmployeePermissionsInput,
  UpdateEmployeeInput,
} from "@restaurant/shared";
import { http } from "@/api/http";

/**
 * 员工档案接口（契约类型与入参规则来自 @restaurant/shared）。
 * - list：仅超管；只回脱敏摘要（*Masked），不含隐私明文；
 * - get：仅超管；详情明文（含隐私字段）——列表点「编辑」前必须先 get 拉详情；
 * - me：任意已登录员工看自己的完整档案（零参数，服务端从令牌取人）；
 * - payrollRoster：财务/超管只读发薪名册（服务端按门店数据范围收口）。
 */
export const employeeApi = {
  list: (params: Partial<ListEmployeesQuery>) =>
    http.get<PageData<EmployeeListItem>>("/employees", { params }),
  get: (id: string) => http.get<EmployeeProfile>(`/employees/${id}`),
  create: (input: CreateEmployeeInput) => http.post<EmployeeProfile>("/employees", input),
  update: (id: string, input: UpdateEmployeeInput) =>
    http.patch<EmployeeProfile>(`/employees/${id}`, input),
  disable: (id: string) => http.post<EmployeeProfile>(`/employees/${id}/disable`),
  enable: (id: string) => http.post<EmployeeProfile>(`/employees/${id}/enable`),
  cancel: (id: string) => http.post<EmployeeProfile>(`/employees/${id}/cancel`),
  resetPassword: (id: string, newPassword: string) =>
    http.post<EmployeeProfile>(`/employees/${id}/reset-password`, { newPassword }),
  /** 超管设置/重置资金复核 PIN（4-6 位数字；不回显） */
  setFundPin: (id: string, pin: string) =>
    http.post<{ employeeId: string; updated: boolean }>(`/employees/${id}/fund-pin`, { pin }),
  /** 权限明细：角色基线 + 账号例外 + 合并后的生效集合 */
  permissions: (id: string) => http.get<EmployeePermissions>(`/employees/${id}/permissions`),
  /** 覆盖式保存账号级权限例外（空数组 = 回到完全按角色） */
  setPermissions: (id: string, input: SetEmployeePermissionsInput) =>
    http.put<EmployeePermissions>(`/employees/${id}/permissions`, input),
  /** 我的档案：本人完整明文（不含内部备注/权限例外） */
  me: () => http.get<MyProfile>("/employees/me"),
  /** 发薪名册：财务/超管只读，明文含发薪必需的联系方式与银行卡；门店范围由后端数据范围决定 */
  payrollRoster: (query: PayrollRosterQuery = {}) =>
    http.get<PayrollRosterItem[]>("/employees/payroll-roster", { params: query }),
};
