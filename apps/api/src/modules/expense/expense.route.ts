/**
 * expense route：前缀 /api/v1/expenses。
 * 期间费用直接归属门店，总部财务与超管维护（expense:manage）；
 * 数据范围由 store.scope 控制：财务白名单只能录/看白名单内的店，越店 403。
 */
import { Router } from "express";
import { PERMISSIONS } from "@restaurant/shared";
import { authenticate, requirePasswordChanged, requirePermission } from "../auth/auth.middleware.js";
import {
  createExpenseHandler,
  deleteExpenseHandler,
  listExpensesHandler,
  updateExpenseHandler,
} from "./expense.controller.js";

export const expenseRouter: Router = Router();
expenseRouter.use(authenticate, requirePasswordChanged, requirePermission(PERMISSIONS.EXPENSE_MANAGE));

expenseRouter.get("/", listExpensesHandler);
expenseRouter.post("/", createExpenseHandler);
expenseRouter.patch("/:id", updateExpenseHandler);
expenseRouter.delete("/:id", deleteExpenseHandler);
