/** order 模块门面：跨模块只允许从这里 import（禁止直接 import 别域的 service/repo）。 */
export { orderRouter } from "./order.route.js";
export {
  aggregateOrdersBySessions,
  aggregatePaidOrdersByChannel,
  countUnpaidOrdersInTx,
  createOrder,
  createOrderInTx,
  emptySessionAggregate,
  getOrder,
  listOrders,
  listOrdersBySession,
  listSessionIdsWithActiveOrders,
  moveOrdersToSessionInTx,
  pushKdsEvent,
  completeSessionOrdersInTx,
  setSessionItemsServedInTx,
  setSessionKitchenHoldInTx,
  updateOrderItemWeight,
  updateOrderStatus,
  voidOrderItem,
  type CreateOrderActor,
  type SessionOrderAggregate,
} from "./order.service.js";
