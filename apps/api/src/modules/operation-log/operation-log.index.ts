/** operation-log 模块门面：路由 + 写入点记录器（供各业务模块事务内调用）。 */
export { operationLogRouter } from "./operation-log.route.js";
export { recordOperationLogTx, recordOperationLog, type OperationLogEntry } from "./operation-log.recorder.js";
