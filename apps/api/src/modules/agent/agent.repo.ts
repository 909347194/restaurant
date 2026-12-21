/**
 * Agent 会话仓储：只服务顾客落库会话（anonymous-first）。
 * 内部人员会话不落库，见 agent.session.ts。
 */
import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "../../infra/db/client.js";
import {
  agentConversations,
  agentMessages,
  type AgentConversationRow,
  type AgentMessageRow,
  type NewAgentMessageRow,
} from "./agent.table.js";
import type { AgentConversationStatus, AgentRole } from "@restaurant/shared";

export interface CreateConversationInput {
  id: string;
  guestId: string;
  storeId: string;
  agentRole: AgentRole;
  title: string | null;
}

export interface AppendMessagesInput {
  conversationId: string;
  messages: Array<{ role: string; content: unknown; toolName?: string | null }>;
}

/**
 * 创建顾客会话（幂等）：并发同 sessionId 时 ON CONFLICT DO NOTHING，
 * 由调用方重新读取。避免两个并发请求同时 find 未命中再 insert 触发主键冲突 500。
 */
export async function createConversationIfAbsent(input: CreateConversationInput): Promise<AgentConversationRow | null> {
  const [row] = await db
    .insert(agentConversations)
    .values({
      id: input.id,
      actorType: "CUSTOMER",
      guestId: input.guestId,
      storeId: input.storeId,
      agentRole: input.agentRole,
      title: input.title,
      status: "ACTIVE",
    })
    .onConflictDoNothing({ target: agentConversations.id })
    .returning();
  return row ?? null;
}

/** 按 ID + guestId 读取（顾客只能读自己 guestId 的会话） */
export async function findConversationById(
  id: string,
  guestId: string,
): Promise<AgentConversationRow | null> {
  const [row] = await db
    .select()
    .from(agentConversations)
    .where(and(eq(agentConversations.id, id), eq(agentConversations.guestId, guestId)))
    .limit(1);
  return row ?? null;
}

/** 列出顾客会话（强制 guestId 过滤 + 分页） */
export async function listConversationsByGuest(
  guestId: string,
  limit: number,
  offset: number,
): Promise<AgentConversationRow[]> {
  return db
    .select()
    .from(agentConversations)
    .where(eq(agentConversations.guestId, guestId))
    .orderBy(desc(agentConversations.updatedAt))
    .limit(limit)
    .offset(offset);
}

/** 顾客会话总数（分页 total，与列表同 guestId 过滤条件） */
export async function countConversationsByGuest(guestId: string): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(agentConversations)
    .where(eq(agentConversations.guestId, guestId));
  return row?.count ?? 0;
}

/** 读取会话消息（按 seq 升序，可选上限=最近 N 条） */
export async function listMessages(
  conversationId: string,
  lastN?: number,
): Promise<AgentMessageRow[]> {
  const base = db
    .select()
    .from(agentMessages)
    .where(eq(agentMessages.conversationId, conversationId))
    .orderBy(desc(agentMessages.seq));
  const rows = lastN ? await base.limit(lastN) : await base;
  return rows.reverse();
}

/**
 * 追加消息并更新会话计数/时间（事务化）。
 * seq 起点以会话的 message_count 为唯一权威来源，事务内 FOR UPDATE 锁会话行，
 * 保证「读计数 → 写消息 → 更新计数」原子，杜绝 seq 与计数漂移（多实例并发也安全）。
 */
export async function appendMessages(input: AppendMessagesInput): Promise<number> {
  if (input.messages.length === 0) {
    const [row] = await db
      .select({ count: agentConversations.messageCount })
      .from(agentConversations)
      .where(eq(agentConversations.id, input.conversationId))
      .limit(1);
    return row?.count ?? 0;
  }
  return db.transaction(async (tx) => {
    const [session] = await tx
      .select({ count: agentConversations.messageCount })
      .from(agentConversations)
      .where(eq(agentConversations.id, input.conversationId))
      .for("update");
    if (!session) {
      throw new Error(`会话不存在，无法追加消息：${input.conversationId}`);
    }
    const startSeq = session.count;
    const values: NewAgentMessageRow[] = input.messages.map((m, i) => ({
      conversationId: input.conversationId,
      seq: startSeq + i + 1,
      role: m.role,
      content: m.content as NewAgentMessageRow["content"],
      toolName: m.toolName ?? null,
    }));
    await tx.insert(agentMessages).values(values);
    const newCount = startSeq + values.length;
    await tx
      .update(agentConversations)
      .set({ messageCount: newCount, lastMessageAt: new Date(), updatedAt: new Date() })
      .where(eq(agentConversations.id, input.conversationId));
    return newCount;
  });
}

/** 归档会话（软删，保留历史） */
export async function archiveConversation(id: string, guestId: string): Promise<boolean> {
  const rows = await db
    .update(agentConversations)
    .set({ status: "ARCHIVED" as AgentConversationStatus, updatedAt: new Date() })
    .where(and(eq(agentConversations.id, id), eq(agentConversations.guestId, guestId)))
    .returning({ id: agentConversations.id });
  return rows.length > 0;
}
