import type {
  CreateEmployeeInput,
  EmployeeProfile,
  ListEmployeesQuery,
  PageData,
  UpdateEmployeeInput,
} from '@restaurant/shared'
import { http } from '@/api/http'

/** 员工管理接口（仅超级管理员；契约类型与入参规则来自 @restaurant/shared） */
export const employeeApi = {
  list: (params: Partial<ListEmployeesQuery>) =>
    http.get<PageData<EmployeeProfile>>('/employees', { params }),
  get: (id: string) => http.get<EmployeeProfile>(`/employees/${id}`),
  create: (input: CreateEmployeeInput) => http.post<EmployeeProfile>('/employees', input),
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
}
