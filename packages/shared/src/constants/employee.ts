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

/**
 * 员工隐私字段（PII）——只对「本人、超级管理员、财务」三类主体可见：
 * - 超级管理员：列表只回脱敏摘要（*Masked），详情才明文；
 * - 财务：独立只读「发薪名册」按门店数据范围可见明文；
 * - 本人：「我的档案」零参数只看自己；
 * - 其他任何角色、其他模块响应、操作日志一律不得出现明文。
 *
 * 与 schemas/employee.ts 的 EmployeeProfile 字段一一对应；新增隐私字段时同步登记，
 * 隐私测试会断言列表响应里不含这些键的明文值。
 */
export const EMPLOYEE_PRIVACY_FIELDS = [
  "phone",
  "wechat",
  "email",
  "idCardNo",
  "address",
  "emergencyContactName",
  "emergencyContactPhone",
  "bankCardNo",
  "bankName",
  "monthlySalary",
] as const;
export type EmployeePrivacyField = (typeof EMPLOYEE_PRIVACY_FIELDS)[number];
