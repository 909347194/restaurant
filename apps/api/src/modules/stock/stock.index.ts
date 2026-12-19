/** stock 模块门面：跨模块只允许从这里 import。 */
export { stockRouter } from "./stock.route.js";
/** 业务事件钩子：订单收款扣减 / 售后退菜冲回，调用方在自己的事务内使用。 */
export {
  deductForOrderTx,
  restockForAdjustmentTx,
  type StockMutationInput,
  type StockMutationLine,
  type StockTx,
} from "./stock.service.js";
