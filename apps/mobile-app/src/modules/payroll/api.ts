import type { MyPayrollResponse } from "@restaurant/shared";
import { http } from "@/src/core/http/client";

/**
 * 工资条接口（App，本人视角）：
 * - mine(month?)：不带 month = 最近一个有工资单的月份；服务端只按当前登录者查，接口不接受员工参数；
 * - 返回 statement=null 表示该月还没出工资条（不是错误）。
 */
export const payrollApi = {
  mine: (month?: string) =>
    http.get<MyPayrollResponse>("/payroll/me", { params: month ? { month } : undefined }),
};

export const payrollKeys = {
  all: ["payroll"] as const,
  mine: (employeeId: string | null, month: string | null) =>
    [...payrollKeys.all, "mine", employeeId, month] as const,
};
