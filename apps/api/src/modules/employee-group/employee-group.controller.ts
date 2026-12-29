/** employee-group controller：校验入参、调 service、组织响应。 */
import type { Request, Response } from "express";
import { employeeGroupQuerySchema, saveEmployeeGroupsSchema } from "@restaurant/shared";
import { success } from "../../core/response/index.js";
import { listEmployeeGroups, saveEmployeeGroups } from "./employee-group.service.js";

export async function listEmployeeGroupsHandler(req: Request, res: Response): Promise<void> {
  const query = employeeGroupQuerySchema.parse(req.query);
  success(res, await listEmployeeGroups(query));
}

export async function saveEmployeeGroupsHandler(req: Request, res: Response): Promise<void> {
  const input = saveEmployeeGroupsSchema.parse(req.body);
  success(res, await saveEmployeeGroups(input));
}
