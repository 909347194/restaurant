/**
 * consumer 会员数据访问：会员主体、第三方身份、会员历史订单查询。
 * 跨模块只经 consumer.index 使用；openid/session_key 不写入日志、不返回客户端。
 */
import { and, count, desc, eq } from "drizzle-orm";
import { db } from "../../infra/db/client.js";
import { orders } from "../order/order.table.js";
import { stores } from "../store/store.table.js";
import {
  consumerMemberIdentities,
  consumerMembers,
  type ConsumerMemberIdentityRow,
  type ConsumerMemberRow,
} from "./consumer.table.js";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface MemberIdentityWithMember {
  identity: ConsumerMemberIdentityRow;
  member: ConsumerMemberRow;
}

export const consumerMemberRepo = {
  async findById(id: string): Promise<ConsumerMemberRow | null> {
    const [row] = await db.select().from(consumerMembers).where(eq(consumerMembers.id, id)).limit(1);
    return row ?? null;
  },

  async findIdentityWithMember(
    provider: string,
    appId: string,
    openId: string,
  ): Promise<MemberIdentityWithMember | null> {
    const [row] = await db
      .select({ identity: consumerMemberIdentities, member: consumerMembers })
      .from(consumerMemberIdentities)
      .innerJoin(consumerMembers, eq(consumerMembers.id, consumerMemberIdentities.memberId))
      .where(
        and(
          eq(consumerMemberIdentities.provider, provider),
          eq(consumerMemberIdentities.appId, appId),
          eq(consumerMemberIdentities.openId, openId),
        ),
      )
      .limit(1);
    return row ?? null;
  },

  /** 新建会员 + 身份（同一事务；并发冲突由 service 捕获唯一键后回读） */
  async createWithIdentity(input: {
    provider: string;
    appId: string;
    openId: string;
    unionId: string | null;
  }): Promise<MemberIdentityWithMember> {
    return db.transaction(async (tx: Tx) => {
      const [member] = await tx
        .insert(consumerMembers)
        .values({ status: "ACTIVE" })
        .returning();
      if (!member) throw new Error("创建会员失败");
      const [identity] = await tx
        .insert(consumerMemberIdentities)
        .values({
          memberId: member.id,
          provider: input.provider,
          appId: input.appId,
          openId: input.openId,
          unionId: input.unionId,
        })
        .returning();
      if (!identity) throw new Error("创建会员身份失败");
      return { identity, member };
    });
  },

  /** 登录成功：刷新最近登录时间，并补写 union_id（首次可能没有） */
  async touchLogin(
    memberId: string,
    identityId: string,
    unionId: string | null,
  ): Promise<ConsumerMemberRow | null> {
    const [member] = await db
      .update(consumerMembers)
      .set({ lastLoginAt: new Date() })
      .where(eq(consumerMembers.id, memberId))
      .returning();
    if (unionId) {
      await db
        .update(consumerMemberIdentities)
        .set({ unionId })
        .where(eq(consumerMemberIdentities.id, identityId));
    }
    return member ?? null;
  },

  /** 会员历史订单（跨店）：按时间倒序分页 */
  async listOrdersByMember(
    memberId: string,
    page: number,
    pageSize: number,
  ): Promise<{
    rows: Array<{ order: typeof orders.$inferSelect; storeName: string }>;
    total: number;
  }> {
    const where = eq(orders.memberId, memberId);
    const [totalRow] = await db.select({ total: count() }).from(orders).where(where);
    const rows = await db
      .select({ order: orders, storeName: stores.name })
      .from(orders)
      .innerJoin(stores, eq(stores.id, orders.storeId))
      .where(where)
      .orderBy(desc(orders.createdAt), desc(orders.orderNo))
      .limit(pageSize)
      .offset((page - 1) * pageSize);
    return { rows, total: totalRow?.total ?? 0 };
  },
};
