/**
 * 公告业务规则。
 *
 * 口径（用户 2026-12-21 确认）：
 * - 只由 Web 管理后台发布（announcement:publish，默认仅超管；门店角色不能发）；
 * - 员工端只读：读当前登录者所在门店可见的公告（全部门店 + 本店）；不在可见范围返回 404（不泄露存在性）；
 * - 状态由服务端按当前时间算：REVOKED（已撤回）> SCHEDULED（未开始）> ACTIVE（生效中）> EXPIRED（已过期）；
 * - 「过了时效就消失」：active 接口只返回 startAt ≤ now < endAt 且未撤回的，客户端不自行算时间；
 * - 发布/撤回写操作日志（ANNOUNCEMENT_PUBLISH / ANNOUNCEMENT_REVOKE）。
 */
import {
  ANNOUNCEMENT_LIST_LIMIT,
  ERROR_CODES,
  type Announcement,
  type AnnouncementListResponse,
  type AnnouncementReadResponse,
  type AnnouncementStatus,
  type CreateAnnouncementInput,
  type PermissionCode,
} from "@restaurant/shared";
import { PERMISSIONS } from "@restaurant/shared";
import { getContext } from "../../core/context/als.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { eq } from "drizzle-orm";
import { db } from "../../infra/db/client.js";
import { getAuthState } from "../employee/employee.service.js";
import { recordOperationLogTx } from "../operation-log/operation-log.recorder.js";
import { storeRepo } from "../store/store.repo.js";
import { assertStoreInScope, resolveStoreScope } from "../store/store.scope.js";
import { announcementRepo } from "./announcement.repo.js";
import { announcements, type AnnouncementRow } from "./announcement.table.js";

function statusOf(row: AnnouncementRow, now: Date): AnnouncementStatus {
  if (row.revokedAt) return "REVOKED";
  if (row.startAt.getTime() > now.getTime()) return "SCHEDULED";
  if (row.endAt.getTime() <= now.getTime()) return "EXPIRED";
  return "ACTIVE";
}

function toDto(row: AnnouncementRow, read: boolean, now: Date): Announcement {
  return {
    id: row.id,
    storeId: row.storeId ?? null,
    title: row.title,
    body: row.body,
    startAt: row.startAt.toISOString(),
    endAt: row.endAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    createdByName: row.createdByName,
    revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
    status: statusOf(row, now),
    read,
  };
}

async function currentOperator(): Promise<{ id: string; name: string; storeId: string | null }> {
  const ctx = getContext();
  if (!ctx.userId) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "未登录", 401);
  const state = await getAuthState(ctx.userId);
  if (!state || state.status !== "ACTIVE") {
    throw new BusinessError(ERROR_CODES.FORBIDDEN, "仅在职员工可以查看公告", 403);
  }
  return { id: ctx.userId, name: state.authUser.name, storeId: state.authUser.storeId ?? null };
}

/** 员工端：当前生效的公告（群聊顶部悬浮条）。最多取 1 条？不——返回全部生效的，由 App 选最新的一条展示并显示「共 N 条」 */
export async function listActiveAnnouncements(): Promise<AnnouncementListResponse> {
  const operator = await currentOperator();
  const now = new Date();
  const rows = await announcementRepo.listVisible({
    storeId: operator.storeId,
    employeeId: operator.id,
    now,
    activeOnly: true,
    limit: ANNOUNCEMENT_LIST_LIMIT,
  });
  return { items: rows.map((row) => toDto(row, row.read, now)) };
}

/** 员工端：全部未撤回公告（含未开始/已过期归档），倒序 */
export async function listAnnouncements(): Promise<AnnouncementListResponse> {
  const operator = await currentOperator();
  const now = new Date();
  const rows = await announcementRepo.listVisible({
    storeId: operator.storeId,
    employeeId: operator.id,
    now,
    activeOnly: false,
    limit: ANNOUNCEMENT_LIST_LIMIT,
  });
  return { items: rows.map((row) => toDto(row, row.read, now)) };
}

/** 校验当前登录者能否看到某条公告（全部门店 或 本店） */
function assertVisible(row: AnnouncementRow | null, storeId: string | null): AnnouncementRow {
  if (!row || row.revokedAt) {
    throw new BusinessError(ERROR_CODES.NOT_FOUND, "公告不存在或已撤回", 404);
  }
  if (row.storeId !== null && row.storeId !== storeId) {
    throw new BusinessError(ERROR_CODES.NOT_FOUND, "公告不存在或已撤回", 404);
  }
  return row;
}

/** 员工端：标记已读（幂等；不可见的公告按不存在处理） */
export async function markAnnouncementRead(id: string): Promise<AnnouncementReadResponse> {
  const operator = await currentOperator();
  const now = new Date();
  const row = assertVisible(await announcementRepo.findById(id), operator.storeId);
  const readAt = await announcementRepo.markRead(row.id, operator.id, now);
  return { readAt: readAt.toISOString() };
}

/** 管理端：发布公告（仅 announcement:publish） */
export async function publishAnnouncement(input: CreateAnnouncementInput): Promise<Announcement> {
  const operator = await currentOperator();
  // 数据范围校验：announcement:publish 可被账号权限例外委派给非超管，
  // 因此必须限制「发给谁」——不能给范围外门店发，也不能以「全部门店」公告覆盖自己的范围外门店。
  const scope = await resolveStoreScope();
  if (input.storeId) {
    assertStoreInScope(scope, input.storeId);
    const store = await storeRepo.findById(input.storeId);
    if (!store) throw new BusinessError(ERROR_CODES.NOT_FOUND, "门店不存在", 404);
  } else if (!scope.crossStore) {
    throw new BusinessError(
      ERROR_CODES.FORBIDDEN,
      "只有总部账号可以发布全部门店公告；门店账号请指定本店",
      403,
    );
  }
  const startAt = new Date(input.startAt);
  const endAt = new Date(input.endAt);
  const now = new Date();

  const row = await db.transaction(async (tx) => {
    const [inserted] = await tx
      .insert(announcements)
      .values({
        storeId: input.storeId ?? null,
        title: input.title,
        body: input.body,
        startAt,
        endAt,
        createdBy: operator.id,
        createdByName: operator.name,
      })
      .returning();
    await recordOperationLogTx(tx, {
      storeId: input.storeId ?? null,
      action: "ANNOUNCEMENT_PUBLISH",
      targetType: "ANNOUNCEMENT",
      targetId: inserted!.id,
      targetLabel: `发布公告：${input.title}`,
      before: null,
      after: { title: input.title, startAt: startAt.toISOString(), endAt: endAt.toISOString() },
      reason: null,
      operatorId: operator.id,
      operatorName: operator.name,
    });
    return inserted!;
  });

  return toDto(row, false, now);
}

/** 管理端：撤回公告（立即从 App 消失；重复撤回幂等返回原行） */
export async function revokeAnnouncement(id: string): Promise<Announcement> {
  const operator = await currentOperator();
  const now = new Date();
  const existing = await announcementRepo.findById(id);
  if (!existing) throw new BusinessError(ERROR_CODES.NOT_FOUND, "公告不存在", 404);

  if (existing.revokedAt) return toDto(existing, false, now);

  const row = await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(announcements)
      .set({ revokedAt: now, updatedAt: now })
      .where(eq(announcements.id, id))
      .returning();
    await recordOperationLogTx(tx, {
      storeId: existing.storeId ?? null,
      action: "ANNOUNCEMENT_REVOKE",
      targetType: "ANNOUNCEMENT",
      targetId: id,
      targetLabel: `撤回公告：${existing.title}`,
      before: { title: existing.title },
      after: { revokedAt: now.toISOString() },
      reason: null,
      operatorId: operator.id,
      operatorName: operator.name,
    });
    return updated!;
  });
  return toDto(row, false, now);
}

/** 管理端：全部公告（含未开始/已过期/已撤回） */
export async function listAnnouncementsForManage(): Promise<AnnouncementListResponse> {
  const rows = await announcementRepo.listAll(100);
  const now = new Date();
  return { items: rows.map((row) => toDto(row, false, now)) };
}

/** 供对齐测试引用的权限码常量 */
export const ANNOUNCEMENT_PUBLISH_PERMISSION: PermissionCode = PERMISSIONS.ANNOUNCEMENT_PUBLISH;
