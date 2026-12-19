/** settlement 模块门面：路由 + 写入守卫（供 order / order-adjustment 事务内调用）。 */
export { settlementRouter } from "./settlement.route.js";
export { assertDayWritable } from "./settlement.guard.js";
