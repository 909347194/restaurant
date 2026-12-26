/** expense 模块门面：跨模块只允许从这里 import。 */
export { expenseRouter } from "./expense.route.js";
/** 成本报表 / 经营总览聚合用：按门店汇总期间费用（直接归属，不做分摊）。 */
export { expenseRepo, type ExpenseAggregateRow } from "./expense.repo.js";
