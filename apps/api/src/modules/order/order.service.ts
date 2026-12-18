/**
 * order 业务逻辑：事务编排在此，不感知 HTTP，可被 HTTP / Agent 工具 / worker 三种入口共用。
 */
import { orderRepo } from "./order.repo.js";
import type { CreateOrderInput } from "./order.schema.js";

export async function createOrder(input: CreateOrderInput): Promise<{ id: string }> {
  // TODO: 桌会话状态校验（就餐中才接单）、幂等键去重、库存校验
  return orderRepo.create(input);
}
