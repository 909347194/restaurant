/**
 * print 模块门面：跨模块只允许从这里 import。
 * HTTP 路由 + 业务事件钩子（结账生成打印任务）+ Socket 下发/回执处理器。
 */
export { printRouter } from "./print.route.js";
export {
  createPrintTask,
  dispatchPending,
  enqueueBizTaskTx,
  findTaskStoreByTaskNo,
  getPrintContentSettings,
  handlePrintAck,
  hasBizTaskInTx,
  hasKitchenTaskInTx,
  listPrinters,
  markStaleSentAsUnknown,
  safeEnqueueBizTaskTx,
  type BizPrintTaskInput,
} from "./print.service.js";
