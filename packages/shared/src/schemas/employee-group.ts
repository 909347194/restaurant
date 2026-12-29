import { z } from "zod";
import {
  EMPLOYEE_GROUP_MAX_COUNT,
  EMPLOYEE_GROUP_MAX_MEMBERS,
  EMPLOYEE_GROUP_NAME_MAX,
} from "../constants/employee-group.js";

/**
 * 门店员工分组（排班页「快捷名单」）契约。
 *
 * - 读：`GET /api/v1/employee-groups?storeId=` → `{ storeId, groups }`（只含当前在职成员，按分组顺序 / 成员顺序）
 * - 写：`PUT /api/v1/employee-groups`，`{ storeId, groups: [{ name, employeeIds }] }` → 整店整体替换（全量覆盖）
 *
 * 为什么整体替换而不是增删改四件套：名单是排班页上的轻量配置（≤10 组），客户端把整份名单当一份文档编辑、
 * 一次保存；服务端一个事务删旧建新，天然幂等、无中间态、不会留下半截名单。
 */
export const employeeGroupQuerySchema = z.object({
  storeId: z.string().uuid("门店 ID 须为 UUID"),
});
export type EmployeeGroupQuery = z.infer<typeof employeeGroupQuerySchema>;

/** 一组快捷名单：id 由服务端生成；employeeIds 已按当前在职过滤并保持原顺序 */
export const employeeGroupSchema = z.object({
  id: z.string(),
  name: z.string(),
  employeeIds: z.array(z.string()),
});
export type EmployeeGroup = z.infer<typeof employeeGroupSchema>;

export const employeeGroupListResponseSchema = z.object({
  storeId: z.string(),
  groups: z.array(employeeGroupSchema),
});
export type EmployeeGroupListResponse = z.infer<typeof employeeGroupListResponseSchema>;

/** 保存入参里的一组：只认名字与成员，不认 id（整体替换，id 每次重新生成） */
export const employeeGroupInputSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "名单名称不能为空")
    .max(EMPLOYEE_GROUP_NAME_MAX, `名单名称最长 ${EMPLOYEE_GROUP_NAME_MAX} 字`),
  employeeIds: z
    .array(z.string().uuid("员工 ID 须为 UUID"))
    .max(EMPLOYEE_GROUP_MAX_MEMBERS, `每组最多 ${EMPLOYEE_GROUP_MAX_MEMBERS} 人`),
});
export type EmployeeGroupInput = z.infer<typeof employeeGroupInputSchema>;

export const saveEmployeeGroupsSchema = z
  .object({
    storeId: z.string().uuid("门店 ID 须为 UUID"),
    groups: z
      .array(employeeGroupInputSchema)
      .max(EMPLOYEE_GROUP_MAX_COUNT, `每个门店最多 ${EMPLOYEE_GROUP_MAX_COUNT} 个名单`),
  })
  .superRefine((value, ctx) => {
    const seenNames = new Set<string>();
    value.groups.forEach((group, index) => {
      if (seenNames.has(group.name)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["groups", index, "name"],
          message: `名单名称不能重复（${group.name}）`,
        });
      }
      seenNames.add(group.name);

      const seenMembers = new Set<string>();
      for (const employeeId of group.employeeIds) {
        if (seenMembers.has(employeeId)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["groups", index, "employeeIds"],
            message: `名单「${group.name}」里同一员工不能重复`,
          });
          break;
        }
        seenMembers.add(employeeId);
      }
    });
  });
export type SaveEmployeeGroupsInput = z.infer<typeof saveEmployeeGroupsSchema>;
