/**
 * 通用操作日志（审计留痕）常量。
 * 设计原则：只记录「会影响钱、库存或对外可见状态」的关键动作（改价、免单、取消、沽清/售罄…），
 * 不做全接口流水——全接口流水噪音大、存储炸、查询无重点；前端/后端/DB 任何入口写关键动作都必须过这里统一登记。
 */

export const OPERATION_LOG_ACTION_TYPES = [
  "PRICE_CHANGE",
  "COMP",
  "REFUND",
  "RETURN_ITEM",
  "ORDER_CANCEL",
  "ORDER_ITEM_VOID",
  "ORDER_ITEM_WEIGH",
  "TABLE_REOPEN",
  "TABLE_KITCHEN_HOLD",
  "RBAC_CONFIG_CHANGE",
  "ITEM_STATUS_CHANGE",
  "STORE_SWITCH",
  "CONSUMER_CONFIG_CHANGE",
  "EMPLOYEE_CHANGE",
  "SCHEDULE_CHANGE",
  "EMPLOYEE_GROUP_CHANGE",
  "CHANNEL_TXN_BACKFILL",
  "ATTENDANCE_CHANGE",
  "ANNOUNCEMENT_PUBLISH",
  "ANNOUNCEMENT_REVOKE",
] as const;
export type OperationLogActionType = (typeof OPERATION_LOG_ACTION_TYPES)[number];

export const OPERATION_LOG_ACTION_LABELS: Record<OperationLogActionType, string> = {
  PRICE_CHANGE: "改价",
  COMP: "免单",
  REFUND: "退款",
  RETURN_ITEM: "售后退菜",
  ORDER_CANCEL: "取消订单",
  ORDER_ITEM_VOID: "退菜（划菜）",
  ORDER_ITEM_WEIGH: "称重菜录入金额",
  TABLE_REOPEN: "重新开台",
  TABLE_KITCHEN_HOLD: "等叫/叫起",
  RBAC_CONFIG_CHANGE: "权限配置变更",
  ITEM_STATUS_CHANGE: "沽清/售罄",
  STORE_SWITCH: "切换门店",
  CONSUMER_CONFIG_CHANGE: "顾客点单配置变更",
  EMPLOYEE_CHANGE: "员工档案变更",
  SCHEDULE_CHANGE: "排班变更",
  EMPLOYEE_GROUP_CHANGE: "排班快捷名单变更",
  CHANNEL_TXN_BACKFILL: "补录渠道流水号",
  ATTENDANCE_CHANGE: "考勤变更（补卡/复核）",
  ANNOUNCEMENT_PUBLISH: "发布公告",
  ANNOUNCEMENT_REVOKE: "撤回公告",
};

/** 操作对象类型：统一由各业务模块登记，便于按「是什么被改」检索。 */
export const OPERATION_LOG_TARGET_TYPES = [
  "ORDER",
  "ORDER_ITEM",
  "TABLE_SESSION",
  "STORE_GOODS",
  "RBAC",
  "STORE",
  "EMPLOYEE",
  "SCHEDULE",
  "EMPLOYEE_GROUP",
  "ATTENDANCE",
  "ANNOUNCEMENT",
  "OTHER",
] as const;
export type OperationLogTargetType = (typeof OPERATION_LOG_TARGET_TYPES)[number];

export const OPERATION_LOG_TARGET_LABELS: Record<OperationLogTargetType, string> = {
  ORDER: "订单",
  ORDER_ITEM: "订单行",
  TABLE_SESSION: "桌台会话",
  STORE_GOODS: "门店菜品",
  RBAC: "角色权限",
  STORE: "门店",
  EMPLOYEE: "员工",
  SCHEDULE: "排班",
  EMPLOYEE_GROUP: "排班快捷名单",
  ATTENDANCE: "考勤",
  ANNOUNCEMENT: "公告",
  OTHER: "其他",
};

/** 操作日志范围口径说明（管理端页面提示用，与实现一致）。 */
export const OPERATION_LOG_SCOPE_NOTE =
  "仅登记关键操作：改价、免单、退款、售后退菜、划菜、取消订单、重新开台、沽清/售罄、切换门店、权限配置变更、员工档案变更、排班快捷名单变更与补录渠道流水号；退款与免单记双人（操作人+复核人）；员工档案变更只记变更字段名，不记隐私字段值（手机号/银行卡号/身份证号等）；数据范围按门店归属控制。";
