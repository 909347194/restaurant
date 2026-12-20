/** Drizzle 表结构汇总：各业务域的表定义放在各自模块内，这里统一导出给 drizzle 实例与迁移工具。 */
export * from "../../modules/employee/employee.table.js";
export * from "../../modules/auth/auth.table.js";
export * from "../../modules/store/store.table.js";
export * from "../../modules/store/goods-option.table.js";
export * from "../../modules/order/order.table.js";
export * from "../../modules/consumer/consumer.table.js";
export * from "../../modules/session/table-session.table.js";
export * from "../../modules/cash-shift/cash-shift.table.js";
export * from "../../modules/stock/stock.table.js";
export * from "../../modules/print/print.table.js";
export * from "../../modules/settlement/settlement.table.js";
export * from "../../modules/rbac/rbac.table.js";
export * from "../../modules/operation-log/operation-log.table.js";
export * from "../../modules/dish/dish.table.js";
export * from "../../modules/chat/chat.table.js";
export * from "../../modules/schedule/schedule.table.js";
export * from "../../modules/payroll/payroll.table.js";
