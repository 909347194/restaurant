/**
 * order 数据访问：Drizzle 强类型查询、隐式带 store_id 过滤（后端规范 5 节）。
 * 硬规则：store_id 缺省必须拒绝，不得退化成查全部；例外仅超管与财务（仅报表/账务读）。
 * 占位：表结构在《详细设计》定稿后接入 drizzle-orm/pg-core。
 */
export interface OrderRepo {
  create(input: unknown): Promise<{ id: string }>;
}

// TODO(详细设计): 依赖 infra/db 的 schema 与事务封装实现真实 repo
export const orderRepo: OrderRepo = {
  async create(input) {
    throw new Error(`orderRepo.create 未实现（详细设计后接入 Drizzle）: ${JSON.stringify(input)}`);
  },
};
