/**
 * 员工（账户）相关常量。
 */

/** 工号固定 11 位数字（系统生成、全局唯一、不可修改） */
export const EMPLOYEE_NO_LENGTH = 11;

/**
 * 账户状态机：ACTIVE（正常）→ DISABLED（停用，可恢复）；ACTIVE/DISABLED → CANCELLED（注销/离职，终态不可恢复）。
 */
export const EMPLOYEE_STATUSES = ["ACTIVE", "DISABLED", "CANCELLED"] as const;
export type EmployeeStatus = (typeof EMPLOYEE_STATUSES)[number];

/** 性别 */
export const GENDERS = ["MALE", "FEMALE", "UNKNOWN"] as const;
export type Gender = (typeof GENDERS)[number];
