/** order 模块门面：跨模块只允许从这里 import（禁止直接 import 别域的 service/repo）。 */
export { orderRouter } from "./order.route.js";
export {
  createOrder,
  getOrder,
  listOrders,
  updateOrderStatus,
} from "./order.service.js";
