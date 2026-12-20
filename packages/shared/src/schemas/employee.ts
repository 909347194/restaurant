import { z } from "zod";
import { ROLE_CODES, type RoleCode } from "../constants/roles.js";
import { EMPLOYEE_NO_LENGTH, EMPLOYEE_STATUSES, GENDERS } from "../constants/employee.js";
import { pageQuerySchema } from "./api.js";
import { permissionCodeSchema, permissionOverrideSchema } from "./rbac.js";

/** 角色编码运行时校验：必须属于 7 个角色之一 */
export const roleCodeSchema = z.enum(Object.values(ROLE_CODES) as [RoleCode, ...RoleCode[]]);

/** 工号：11 位数字（由系统生成，前端只读展示） */
export const employeeNoSchema = z
  .string()
  .regex(/^\d{11}$/, `工号必须是 ${EMPLOYEE_NO_LENGTH} 位数字`);

/** 手机号：11 位中国大陆手机号（联系方式） */
export const phoneSchema = z.string().regex(/^1\d{10}$/, "请输入 11 位手机号");

/** 日期（仅日期部分，YYYY-MM-DD） */
export const dateOnlySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "日期格式应为 YYYY-MM-DD")
  .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)), "无效日期");

/** 工资卡号：12-19 位数字 */
export const bankCardNoSchema = z.string().regex(/^\d{12,19}$/, "工资卡号应为 12-19 位数字");

/** 月薪（元），最多两位小数 */
export const monthlySalarySchema = z
  .number({ required_error: "请输入月薪", invalid_type_error: "请输入月薪" })
  .finite("请输入有效月薪")
  .min(0, "薪资不能为负")
  .max(9_999_999.99, "薪资超出范围")
  .refine((v) => Math.abs(Math.round(v * 100) - v * 100) < 1e-6, "薪资最多两位小数");

/** 密码策略：8-64 位且同时包含字母和数字（新建账户 / 重置密码 / 修改密码共用） */
export const passwordPolicySchema = z
  .string()
  .min(8, "密码至少 8 位")
  .max(64, "密码最多 64 位")
  .regex(/^(?=.*[A-Za-z])(?=.*\d)[\x21-\x7e]+$/, "密码需包含字母和数字，仅限可见字符");

/** 员工档案（管理端视图：含薪资、工资卡等敏感信息，仅超管可见） */
export const employeeProfileSchema = z.object({
  id: z.string(),
  employeeNo: employeeNoSchema,
  name: z.string(),
  phone: z.string(),
  gender: z.enum(GENDERS),
  roles: z.array(roleCodeSchema),
  /** 所属门店；总部角色（超管/财务）为空。优先于 orgUnitId */
  storeId: z.string().nullable(),
  /** 所属组织节点（业态/区域/门店）；门店职能线挂点为根取子树门店 */
  orgUnitId: z.string().uuid().nullable(),
  /**
   * 总部职能（财务）显式门店白名单：空表示全店，非空表示仅这几家店（只读）。
   * 超管始终全店、不受此限制，故超管档案此字段恒为空。
   */
  scopeStoreIds: z.array(z.string()),
  /** 入职日期 YYYY-MM-DD */
  hireDate: z.string(),
  /** 月薪（元） */
  monthlySalary: z.number(),
  /** 工资卡号 */
  bankCardNo: z.string().nullable(),
  /** 开户行 */
  bankName: z.string().nullable(),
  remark: z.string().nullable(),
  status: z.enum(EMPLOYEE_STATUSES),
  /** 首次登录 / 被重置密码后要求修改密码 */
  mustChangePassword: z.boolean(),
  /** 离职（注销）日期 YYYY-MM-DD，在职为空 */
  leftDate: z.string().nullable(),
  createdAt: z.string(),
  /**
   * 账号级权限例外：角色基线之外额外授予的权限码。
   * 为空即「完全按角色」，绝大多数账号都是这个状态。
   */
  permissionGrants: z.array(permissionCodeSchema).default([]),
  /** 账号级权限例外：从角色基线里收回的权限码 */
  permissionRevokes: z.array(permissionCodeSchema).default([]),
});
export type EmployeeProfile = z.infer<typeof employeeProfileSchema>;

/**
 * 员工权限明细（员工管理「权限」弹窗 / 建档预览用）：
 * rolePermissions 是角色基线，grants/revokes 是例外，effective 是合并后的真实生效集合。
 * 前端用 shared 的 applyPermissionOverrides 复算，排查时以 effective 为准。
 */
export const employeePermissionsSchema = z.object({
  employeeId: z.string(),
  roles: z.array(roleCodeSchema),
  rolePermissions: z.array(permissionCodeSchema),
  grants: z.array(permissionCodeSchema),
  revokes: z.array(permissionCodeSchema),
  effective: z.array(permissionCodeSchema),
});
export type EmployeePermissions = z.infer<typeof employeePermissionsSchema>;

/** 覆盖式保存账号级权限例外（独立「权限」弹窗；传空数组 = 回到完全按角色） */
export const setEmployeePermissionsSchema = permissionOverrideSchema;
export type SetEmployeePermissionsInput = z.infer<typeof setEmployeePermissionsSchema>;

/** 带账号例外的账号（权限配置页总览用，不含薪资等敏感档案字段） */
export const employeePermissionExceptionSchema = z.object({
  id: z.string(),
  employeeNo: employeeNoSchema,
  name: z.string(),
  roles: z.array(roleCodeSchema),
  status: z.enum(EMPLOYEE_STATUSES),
  grants: z.array(permissionCodeSchema),
  revokes: z.array(permissionCodeSchema),
});
export type EmployeePermissionException = z.infer<typeof employeePermissionExceptionSchema>;

/** 创建员工账户（仅超级管理员）：工号由系统生成，不由入参传入 */
export const createEmployeeSchema = z.object({
  name: z.string().trim().min(1, "请输入姓名").max(32, "姓名最多 32 字"),
  phone: phoneSchema,
  gender: z.enum(GENDERS).default("UNKNOWN"),
  roles: z.array(roleCodeSchema).min(1, "至少分配一个角色"),
  /** 所属门店 ID（老归属，优先）；总部角色不填或传 null */
  storeId: z.string().min(1).nullable().optional(),
  /** 所属组织节点 ID（新归属：业态/区域/门店）；与 storeId 至少填其一，两者都填时须指向同一门店子树 */
  orgUnitId: z.string().uuid().nullable().optional(),
  /** 财务专属：限定可见门店（只读）；空/不填表示全店。传值时须含 FINANCE 角色且 storeId/orgUnitId 为空，门店须存在 */
  scopeStoreIds: z.array(z.string().min(1)).optional(),
  hireDate: dateOnlySchema,
  monthlySalary: monthlySalarySchema,
  bankCardNo: bankCardNoSchema.nullable().optional(),
  bankName: z.string().trim().max(64).nullable().optional(),
  remark: z.string().trim().max(500).nullable().optional(),
  /** 账号级权限例外（可选）：额外授予，须在 PERMISSIONS 内且不能是 employee:manage */
  permissionGrants: z.array(permissionCodeSchema).max(64).optional(),
  /** 账号级权限例外（可选）：从角色基线收回 */
  permissionRevokes: z.array(permissionCodeSchema).max(64).optional(),
  /** 初始密码，首次登录后强制修改 */
  initialPassword: passwordPolicySchema,
});
export type CreateEmployeeInput = z.infer<typeof createEmployeeSchema>;

/** 修改员工档案（工号/密码/状态不在其中；状态走停用/启用/注销动作） */
export const updateEmployeeSchema = z
  .object({
    name: z.string().trim().min(1).max(32).optional(),
    phone: phoneSchema.optional(),
    gender: z.enum(GENDERS).optional(),
    roles: z.array(roleCodeSchema).min(1).optional(),
    storeId: z.string().min(1).nullable().optional(),
    orgUnitId: z.string().uuid().nullable().optional(),
    scopeStoreIds: z.array(z.string().min(1)).optional(),
    hireDate: dateOnlySchema.optional(),
    monthlySalary: monthlySalarySchema.optional(),
    bankCardNo: bankCardNoSchema.nullable().optional(),
    bankName: z.string().trim().max(64).nullable().optional(),
    remark: z.string().trim().max(500).nullable().optional(),
    /** 覆盖式修改账号级权限例外：传空数组即「回到完全按角色」 */
    permissionGrants: z.array(permissionCodeSchema).max(64).optional(),
    permissionRevokes: z.array(permissionCodeSchema).max(64).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "至少修改一项" });
export type UpdateEmployeeInput = z.infer<typeof updateEmployeeSchema>;

/** 员工列表查询 */
export const listEmployeesQuerySchema = pageQuerySchema.extend({
  /** 按工号/姓名/手机号模糊搜索 */
  keyword: z.string().trim().max(64).optional(),
  status: z.enum(EMPLOYEE_STATUSES).optional(),
  role: roleCodeSchema.optional(),
});
export type ListEmployeesQuery = z.infer<typeof listEmployeesQuerySchema>;

/** 超管重置他人密码 */
export const resetPasswordSchema = z.object({
  newPassword: passwordPolicySchema,
});
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;

/** 本人修改密码 */
export const changePasswordSchema = z.object({
  oldPassword: z.string().min(1, "请输入原密码").max(64),
  newPassword: passwordPolicySchema,
});
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;

/**
 * 资金复核 PIN：4-6 位纯数字，与登录密码隔离（超管代设，本人不通过登录态修改）。
 * 用于退款/免单的经理二次确认，避免知道收银密码即可单笔冲减实收。
 */
export const fundPinSchema = z.string().regex(/^\d{4,6}$/, "复核 PIN 须为 4-6 位数字");
export type FundPin = z.infer<typeof fundPinSchema>;

/** 超管为员工设置/重置资金复核 PIN */
export const setFundPinSchema = z.object({ pin: fundPinSchema });
export type SetFundPinInput = z.infer<typeof setFundPinSchema>;
