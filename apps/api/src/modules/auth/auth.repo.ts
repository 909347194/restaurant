/** auth 数据访问：refresh token 会话的签发、查找、吊销（只存哈希）。 */
import { and, eq, isNull, lt } from "drizzle-orm";
import { db } from "../../infra/db/client.js";
import { refreshTokens, type RefreshTokenRow } from "./auth.table.js";

export const authRepo = {
  async insertToken(values: {
    employeeId: string;
    familyId: string;
    tokenHash: string;
    tokenVersion: number;
    expiresAt: Date;
    client: string;
  }): Promise<RefreshTokenRow> {
    const [row] = await db.insert(refreshTokens).values(values).returning();
    if (!row) throw new Error("保存 refresh token 失败");
    return row;
  },

  async findByTokenHash(tokenHash: string): Promise<RefreshTokenRow | null> {
    const [row] = await db
      .select()
      .from(refreshTokens)
      .where(eq(refreshTokens.tokenHash, tokenHash))
      .limit(1);
    return row ?? null;
  },

  /** 吊销指定会话（正常轮换 / 登出）：只处理仍有效的那一条 */
  async revokeById(id: string): Promise<void> {
    await db
      .update(refreshTokens)
      .set({ revokedAt: new Date() })
      .where(and(eq(refreshTokens.id, id), isNull(refreshTokens.revokedAt)));
  },

  /**
   * 原子轮换：条件吊销旧 token + 写入新 token 在同一个事务内完成。
   * 返回 false 表示旧 token 已被并发请求轮换（或已吊销），调用方应按重放处理吊销整个家族。
   */
  async rotateToken(
    oldId: string,
    values: {
      employeeId: string;
      familyId: string;
      tokenHash: string;
      tokenVersion: number;
      expiresAt: Date;
      client: string;
    },
  ): Promise<boolean> {
    return db.transaction(async (tx) => {
      const revoked = await tx
        .update(refreshTokens)
        .set({ revokedAt: new Date() })
        .where(and(eq(refreshTokens.id, oldId), isNull(refreshTokens.revokedAt)))
        .returning({ id: refreshTokens.id });
      if (revoked.length === 0) return false;
      await tx.insert(refreshTokens).values(values).returning();
      return true;
    });
  },

  /**
   * 重放检测：吊销整个会话家族的所有有效 token。
   * 令牌被盗者用已轮换掉的旧 token 刷新时触发——连真会话一起吊销，强制重新登录。
   */
  async revokeFamily(familyId: string): Promise<void> {
    await db
      .update(refreshTokens)
      .set({ revokedAt: new Date() })
      .where(and(eq(refreshTokens.familyId, familyId), isNull(refreshTokens.revokedAt)));
  },

  /** 批量吊销指定员工的全部会话（重设 tokenVersion 后的兜底，可选） */
  async revokeAllForEmployee(employeeId: string): Promise<void> {
    await db
      .update(refreshTokens)
      .set({ revokedAt: new Date() })
      .where(and(eq(refreshTokens.employeeId, employeeId), isNull(refreshTokens.revokedAt)));
  },

  /** 清理已过期会话（供 BullMQ 定时任务调用） */
  async deleteExpired(now: Date = new Date()): Promise<number> {
    const rows = await db
      .delete(refreshTokens)
      .where(lt(refreshTokens.expiresAt, now))
      .returning({ id: refreshTokens.id });
    return rows.length;
  },
};
