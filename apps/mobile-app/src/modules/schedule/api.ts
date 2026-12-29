import type {
  EmployeeGroupListResponse,
  MyScheduleResponse,
  SaveEmployeeGroupsInput,
  ScheduleBatchUpsertInput,
  ScheduleBatchUpsertResponse,
  StoreScheduleResponse,
} from "@restaurant/shared";
import { http } from "@/src/core/http/client";

/**
 * 排班接口（App）：
 * - my：本人排班，任何登录员工可读（服务端只按当前登录者查，不接受客户端传人）；
 * - store：门店排班管理视图（管理者），返回本店在职员工名单 + 区间内排班行；
 * - batchUpsert：批量写排班（shiftCode=null 表示清空该天），整批成功或整批失败。
 */
export const scheduleApi = {
  my: (from: string, to: string) =>
    http.get<MyScheduleResponse>("/schedules/my", { params: { from, to } }),

  store: (storeId: string, from: string, to: string) =>
    http.get<StoreScheduleResponse>("/schedules/store", { params: { storeId, from, to } }),

  batchUpsert: (input: ScheduleBatchUpsertInput) =>
    http.put<ScheduleBatchUpsertResponse>("/schedules", input),
};

/**
 * 门店员工分组（排班页「快捷名单」）接口：
 * - list：读本店名单（已按当前在职过滤）；
 * - save：整店整体保存（全量覆盖，客户端把整份名单当一份文档提交）。
 */
export const employeeGroupApi = {
  list: (storeId: string) =>
    http.get<EmployeeGroupListResponse>("/employee-groups", { params: { storeId } }),

  save: (input: SaveEmployeeGroupsInput) =>
    http.put<EmployeeGroupListResponse>("/employee-groups", input),
};

export const scheduleKeys = {
  all: ["schedule"] as const,
  my: (employeeId: string, from: string, to: string) =>
    [...scheduleKeys.all, "my", employeeId, from, to] as const,
  store: (storeId: string, from: string, to: string) =>
    [...scheduleKeys.all, "store", storeId, from, to] as const,
  groups: (storeId: string) => [...scheduleKeys.all, "groups", storeId] as const,
};
