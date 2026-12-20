/**
 * operation-log route：独立前缀 /api/v1/operation-logs。
 * 读门槛：登录即可（数据范围由 service 的 resolveStoreScope 过滤：超管/财务跨店，门店职能线仅本店）。
 * 写接口只有一个例外：切店留痕（上下文切换不是业务数据写入，但需审计）；
 * 操作人从 ALS 身份取、两端门店在 scope 内校验，外部仍无法伪造或删除别人的日志。
 * 其余操作日志只由各业务写入点在自己的事务内记录。
 */
import { Router } from "express";
import { authenticate, requirePasswordChanged } from "../auth/auth.middleware.js";
import { listOperationLogsHandler, recordStoreSwitchHandler } from "./operation-log.controller.js";

export const operationLogRouter: Router = Router();
operationLogRouter.use(authenticate, requirePasswordChanged);
operationLogRouter.get("/", listOperationLogsHandler);
operationLogRouter.post("/store-switch", recordStoreSwitchHandler);
