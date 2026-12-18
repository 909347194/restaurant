import { randomUUID } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { pinoLogger } from "./logger.js";
import { als } from "../context/als.js";

/**
 * 请求上下文中间件：最先进 ALS，每条日志带 requestId 串全链路（后端规范 8 节）。
 */
export function requestContext(req: Request, res: Response, next: NextFunction): void {
  const requestId = (req.headers["x-request-id"] as string) ?? randomUUID();
  res.setHeader("x-request-id", requestId);
  als.run({ requestId }, () => {
    res.on("finish", () => pinoLogger.info({ requestId, method: req.method, url: req.url, status: res.statusCode }));
    next();
  });
}
