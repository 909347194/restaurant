/** expense controller：校验入参、调 service、组织响应；不写 try-catch（全局错误中间件兜底）。 */
import type { Request, Response } from "express";
import {
  createExpenseSchema,
  listExpensesQuerySchema,
  updateExpenseSchema,
} from "@restaurant/shared";
import { success } from "../../core/response/index.js";
import { createExpense, deleteExpense, listExpenses, updateExpense } from "./expense.service.js";

export async function listExpensesHandler(req: Request, res: Response): Promise<void> {
  success(res, await listExpenses(listExpensesQuerySchema.parse(req.query)));
}

export async function createExpenseHandler(req: Request, res: Response): Promise<void> {
  success(res, await createExpense(createExpenseSchema.parse(req.body)), 201);
}

export async function updateExpenseHandler(req: Request, res: Response): Promise<void> {
  success(res, await updateExpense(String(req.params.id), updateExpenseSchema.parse(req.body)));
}

export async function deleteExpenseHandler(req: Request, res: Response): Promise<void> {
  await deleteExpense(String(req.params.id));
  success(res, { ok: true });
}
