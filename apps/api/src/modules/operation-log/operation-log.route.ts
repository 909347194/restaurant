/**
 * operation-log route：独立前缀 /api/v1/operation-logs。
 * 读门槛：登录即可（数据范围由 service 的 resolveStoreScope 过滤：超管/财务跨店，门店职能线仅本店）。
 * 不设写接口——操作日志只由业务写入点在自己的事务内记录，外部无法伪造或删除。
 */
import { Router } from "express";
import { authenticate, requirePasswordChanged } from "../auth/auth.middleware.js";
import { listOperationLogsHandler } from "./operation-log.controller.js";

export const operationLogRouter: Router = Router();
operationLogRouter.use(authenticate, requirePasswordChanged);
operationLogRouter.get("/", listOperationLogsHandler);
