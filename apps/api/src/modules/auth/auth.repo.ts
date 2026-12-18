/** auth 数据访问：refresh token 会话的签发、查找、吊销（只存哈希）。 */
import { and, eq, isNull } from "drizzle-orm";
import { db } from "../../infra/db/client.js";
import { refreshTokens, type RefreshTokenRow } from "./auth.table.js";

export const authRepo = {
  async insertToken(values: {
    employeeId: string;
    tokenHash: string;
    tokenVersion: number;
    expiresAt: Date;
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

  /** 吊销指定会话（轮换 / 登出）：只处理仍有效的那一条 */
  async revokeById(id: string): Promise<void> {
    await db
      .update(refreshTokens)
      .set({ revokedAt: new Date() })
      .where(and(eq(refreshTokens.id, id), isNull(refreshTokens.revokedAt)));
  },
};
