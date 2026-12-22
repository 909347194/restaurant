/**
 * 公告业务规则（2026-12-21 口径更新）。
 *
 * - 发布权：`announcement:publish` —— 店长 + 总部职能域（ROLE_DEFINITIONS.domain = HQ，含未来新增总部角色）；
 * - 范围（服务端按数据范围收口）：
 *   · ALL（全部门店）：仅总部跨店范围可发；门店账号 403；
 *   · STORES（指定门店 1..N）：每家门店都要在发布者数据范围内（店长天然只有本店）；
 * - 署名：发布人姓名 + 发布时身份快照（createdByTitle，如「总部 · 超级管理员」「武汉光谷店 · 店长」），不随调岗漂移；
 * - 撤回：记撤回人（revokedBy / revokedByName）与时间；门店账号只能撤回自己范围内的 STORES 公告；
 * - 员工端只读：可见范围 = ALL 公告 + 数据范围内门店的 STORES 公告（总部跨店范围全可见）；不可见返回 404 不泄露存在性；
 * - 状态由服务端按当前时间算：REVOKED（已撤回）> SCHEDULED（未开始）> ACTIVE（生效中）> EXPIRED（已过期）；
 * - 发布/撤回写操作日志（ANNOUNCEMENT_PUBLISH / ANNOUNCEMENT_REVOKE），来源端由写入口审计自动记。
 */
import {
  ANNOUNCEMENT_LIST_LIMIT,
  ERROR_CODES,
  PERMISSIONS,
  ROLE_CODES,
  ROLE_LABELS,
  isHqRole,
  resolveAnnouncementScopeInput,
  type Announcement,
  type AnnouncementListResponse,
  type AnnouncementReadResponse,
  type AnnouncementStatus,
  type AnnouncementStoreTarget,
  type CreateAnnouncementInput,
  type PermissionCode,
  type RoleCode,
} from "@restaurant/shared";
import { getContext } from "../../core/context/als.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { eq } from "drizzle-orm";
import { db } from "../../infra/db/client.js";
import { getAuthState } from "../employee/employee.service.js";
import { notifyEmployees } from "../notification/notification.service.js";
import { notificationRepo } from "../notification/notification.repo.js";
import { pinoLogger } from "../../core/middleware/logger.js";
import { recordOperationLogTx } from "../operation-log/operation-log.recorder.js";
import { storeRepo } from "../store/store.repo.js";
import { assertStoreInScope, resolveStoreScope } from "../store/store.scope.js";
import { announcementRepo } from "./announcement.repo.js";
import { announcements, announcementStores, type AnnouncementRow } from "./announcement.table.js";

/** 展示用：多渠道多角色时取哪个做署名身份（越靠前越"主身份"） */
const DISPLAY_ROLE_PRIORITY: readonly string[] = [
  ROLE_CODES.SUPER_ADMIN,
  ROLE_CODES.FINANCE,
  ROLE_CODES.STORE_MANAGER,
  ROLE_CODES.MANAGER,
  ROLE_CODES.HEAD_CHEF,
  ROLE_CODES.DEPUTY_HEAD_CHEF,
  ROLE_CODES.STAFF,
];

function statusOf(row: AnnouncementRow, now: Date): AnnouncementStatus {
  if (row.revokedAt) return "REVOKED";
  if (row.startAt.getTime() > now.getTime()) return "SCHEDULED";
  if (row.endAt.getTime() <= now.getTime()) return "EXPIRED";
  return "ACTIVE";
}

function toDto(
  row: AnnouncementRow,
  read: boolean,
  now: Date,
  stores: AnnouncementStoreTarget[],
): Announcement {
  const scopeType = row.scopeType === "STORES" ? "STORES" : "ALL";
  return {
    id: row.id,
    storeId: row.storeId ?? null,
    scopeType,
    stores: scopeType === "STORES" ? stores : [],
    title: row.title,
    body: row.body,
    startAt: row.startAt.toISOString(),
    endAt: row.endAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    createdByName: row.createdByName,
    createdByTitle: row.createdByTitle,
    revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
    revokedByName: row.revokedAt ? row.revokedByName || null : null,
    status: statusOf(row, now),
    read,
  };
}

/** 批量把行转 DTO（一次性取目标门店，避免 N+1） */
async function toDtos(
  rows: (AnnouncementRow & { read: boolean })[],
  now: Date,
): Promise<Announcement[]> {
  const ids = rows.filter((row) => row.scopeType === "STORES").map((row) => row.id);
  const targets = await announcementRepo.listTargets(ids);
  return rows.map((row) => toDto(row, row.read, now, targets.get(row.id) ?? []));
}

interface Operator {
  id: string;
  name: string;
  storeId: string | null;
  roles: string[];
}

async function currentOperator(): Promise<Operator> {
  const ctx = getContext();
  if (!ctx.userId) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "未登录", 401);
  const state = await getAuthState(ctx.userId);
  if (!state || state.status !== "ACTIVE") {
    throw new BusinessError(ERROR_CODES.FORBIDDEN, "仅在职员工可以查看公告", 403);
  }
  return {
    id: ctx.userId,
    name: state.authUser.name,
    storeId: state.authUser.storeId ?? null,
    roles: [...state.authUser.roles],
  };
}

/** 当前登录者的可见范围：总部门店归属为空 → 用数据范围的 storeIds；跨店范围 → 全可见 */
async function viewerScope(
  operator: Operator,
): Promise<{ allStores: boolean; storeIds: string[] }> {
  const scope = await resolveStoreScope();
  if (operator.storeId) return { allStores: false, storeIds: [operator.storeId] };
  return { allStores: scope.crossStore, storeIds: [...scope.storeIds] };
}

/**
 * 签署身份快照（发布时算好落库）：
 * - 总部职能域：「总部 · 超级管理员」/「总部 · 财务」（未来新增总部角色同样按 ROLE_LABELS 出标签）；
 * - 门店角色：「{门店名} · 店长」（取不到门店名时退化为角色标签）。
 */
async function buildPublisherTitle(operator: Operator): Promise<string> {
  const priority = DISPLAY_ROLE_PRIORITY.find((role) => operator.roles.includes(role));
  const hqRole = operator.roles.find((role) => isHqRole(role));
  const roleCode = (hqRole ?? priority ?? operator.roles[0] ?? "") as RoleCode;
  const label = ROLE_LABELS[roleCode] ?? roleCode;
  if (hqRole) return `总部 · ${label}`;
  if (operator.storeId) {
    const store = await storeRepo.findById(operator.storeId);
    if (store) return `${store.name} · ${label}`;
  }
  return label;
}

/** 员工端：当前生效的公告（群聊顶部悬浮条）。返回全部生效的，由 App 选最新一条展示并显示「共 N 条」 */
export async function listActiveAnnouncements(): Promise<AnnouncementListResponse> {
  const operator = await currentOperator();
  const now = new Date();
  const viewer = await viewerScope(operator);
  const rows = await announcementRepo.listVisible({
    allStores: viewer.allStores,
    storeIds: viewer.storeIds,
    employeeId: operator.id,
    now,
    activeOnly: true,
    limit: ANNOUNCEMENT_LIST_LIMIT,
  });
  return { items: await toDtos(rows, now) };
}

/** 员工端：全部未撤回公告（含未开始/已过期归档），倒序 */
export async function listAnnouncements(): Promise<AnnouncementListResponse> {
  const operator = await currentOperator();
  const now = new Date();
  const viewer = await viewerScope(operator);
  const rows = await announcementRepo.listVisible({
    allStores: viewer.allStores,
    storeIds: viewer.storeIds,
    employeeId: operator.id,
    now,
    activeOnly: false,
    limit: ANNOUNCEMENT_LIST_LIMIT,
  });
  return { items: await toDtos(rows, now) };
}

/** 校验当前登录者能否看到某条公告（ALL 公告 或 目标门店命中自己的可见范围 或 总部跨店范围） */
async function assertVisible(
  row: AnnouncementRow | null,
  viewer: { allStores: boolean; storeIds: string[] },
): Promise<AnnouncementRow> {
  if (!row || row.revokedAt) {
    throw new BusinessError(ERROR_CODES.NOT_FOUND, "公告不存在或已撤回", 404);
  }
  if (viewer.allStores || row.scopeType !== "STORES") return row;
  const visible = await announcementRepo.hasTargetInStores(row.id, viewer.storeIds);
  if (!visible) throw new BusinessError(ERROR_CODES.NOT_FOUND, "公告不存在或已撤回", 404);
  return row;
}

/** 员工端：标记已读（幂等；不可见的公告按不存在处理） */
export async function markAnnouncementRead(id: string): Promise<AnnouncementReadResponse> {
  const operator = await currentOperator();
  const now = new Date();
  const viewer = await viewerScope(operator);
  const row = await assertVisible(await announcementRepo.findById(id), viewer);
  const readAt = await announcementRepo.markRead(row.id, operator.id, now);
  return { readAt: readAt.toISOString() };
}

/** 发布端：发布公告（announcement:publish；范围按数据范围收口，署名快照，写审计日志） */
export async function publishAnnouncement(input: CreateAnnouncementInput): Promise<Announcement> {
  const operator = await currentOperator();
  const scope = await resolveStoreScope();
  const target = resolveAnnouncementScopeInput(input);

  let storeIds: string[] = [];
  if (target.scopeType === "ALL") {
    // 全部门店公告只有总部跨店范围可发（门店账号即使有发布权限也只能发自己范围内的门店）
    if (!scope.crossStore) {
      throw new BusinessError(
        ERROR_CODES.FORBIDDEN,
        "只有总部账号可以发布全部门店公告；门店账号请选择本店",
        403,
      );
    }
  } else {
    if (target.storeIds.length === 0) {
      throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "请选择至少一个门店", 400);
    }
    for (const storeId of target.storeIds) {
      assertStoreInScope(scope, storeId);
      const store = await storeRepo.findById(storeId);
      if (!store) throw new BusinessError(ERROR_CODES.NOT_FOUND, "门店不存在", 404);
    }
    storeIds = target.storeIds;
  }

  const startAt = new Date(input.startAt);
  const endAt = new Date(input.endAt);
  const now = new Date();
  const createdByTitle = await buildPublisherTitle(operator);
  // 旧字段 storeId 兼容：单店 STORES 时冗余写门店 id，其余 NULL
  const legacyStoreId = storeIds.length === 1 ? storeIds[0]! : null;

  const row = await db.transaction(async (tx) => {
    const [inserted] = await tx
      .insert(announcements)
      .values({
        storeId: legacyStoreId,
        scopeType: target.scopeType,
        title: input.title,
        body: input.body,
        startAt,
        endAt,
        createdBy: operator.id,
        createdByName: operator.name,
        createdByTitle,
      })
      .returning();
    if (storeIds.length > 0) {
      await tx
        .insert(announcementStores)
        .values(storeIds.map((storeId) => ({ announcementId: inserted!.id, storeId })));
    }
    await recordOperationLogTx(tx, {
      storeId: legacyStoreId,
      action: "ANNOUNCEMENT_PUBLISH",
      targetType: "ANNOUNCEMENT",
      targetId: inserted!.id,
      targetLabel: `发布公告：${input.title}`,
      before: null,
      after: {
        title: input.title,
        scopeType: target.scopeType,
        storeIds,
        startAt: startAt.toISOString(),
        endAt: endAt.toISOString(),
        createdByName: operator.name,
        createdByTitle,
      },
      reason: null,
      operatorId: operator.id,
      operatorName: operator.name,
    });
    return inserted!;
  });

  const targets =
    storeIds.length > 0 ? ((await announcementRepo.listTargets([row.id])).get(row.id) ?? []) : [];

  // 新公告通知可见范围内的在职员工（立即生效才通知；定时公告一期不补推，见设计文档）；
  // 收件人解析 / 通知失败只记日志，不影响公告发布结果；发布人自己不通知自己
  if (startAt.getTime() <= now.getTime()) {
    try {
      const recipientIds =
        target.scopeType === "ALL"
          ? await notificationRepo.listActiveEmployeeIdsForStores("ALL")
          : await notificationRepo.listActiveEmployeeIdsForStores(storeIds);
      await notifyEmployees({
        employeeIds: recipientIds,
        type: "ANNOUNCEMENT_PUBLISHED",
        title: "新公告",
        body: input.title,
        data: { route: "/announcements", announcementId: row.id },
        excludeEmployeeId: operator.id,
      });
    } catch (error) {
      pinoLogger.warn({ err: String(error) }, "公告通知分发失败（忽略，不影响发布）");
    }
  }

  return toDto(row, false, now, targets);
}

/** 某条公告的目标门店是否全部落在给定范围内（门店账号撤回权限的收口口径） */
async function targetsWithinScope(id: string, storeIds: readonly string[]): Promise<boolean> {
  const targets = (await announcementRepo.listTargets([id])).get(id) ?? [];
  if (targets.length === 0) return false;
  return targets.every((target) => storeIds.includes(target.id));
}

/** 发布端：撤回公告（立即从 App 消失；记撤回人；重复撤回幂等返回原行） */
export async function revokeAnnouncement(id: string): Promise<Announcement> {
  const operator = await currentOperator();
  const scope = await resolveStoreScope();
  const now = new Date();
  const existing = await announcementRepo.findById(id);
  if (!existing) throw new BusinessError(ERROR_CODES.NOT_FOUND, "公告不存在", 404);

  const existingTargets =
    existing.scopeType === "STORES"
      ? ((await announcementRepo.listTargets([id])).get(id) ?? [])
      : [];

  // 门店账号只能撤回自己范围内的 STORES 公告；全公司公告只有总部跨店范围能撤回。
  // 权限校验放在「已撤回 → 幂等返回」之前：已撤回的公告也不能向无权者返回成功。
  if (!scope.crossStore) {
    const allowed =
      existing.scopeType === "STORES" && (await targetsWithinScope(id, scope.storeIds));
    if (!allowed) {
      throw new BusinessError(ERROR_CODES.FORBIDDEN, "无权撤回该公告", 403);
    }
  }

  if (existing.revokedAt) {
    return toDto(existing, false, now, existingTargets);
  }

  const legacyStoreId = existingTargets.length === 1 ? existingTargets[0]!.id : null;
  const row = await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(announcements)
      .set({
        revokedAt: now,
        revokedBy: operator.id,
        revokedByName: operator.name,
        updatedAt: now,
      })
      .where(eq(announcements.id, id))
      .returning();
    await recordOperationLogTx(tx, {
      storeId: legacyStoreId,
      action: "ANNOUNCEMENT_REVOKE",
      targetType: "ANNOUNCEMENT",
      targetId: id,
      targetLabel: `撤回公告：${existing.title}`,
      // 审计行自包含：带范围（scopeType + storeIds）与署名快照（原发布人/身份），日志页无需再查公告主表
      before: { title: existing.title },
      after: {
        title: existing.title,
        scopeType: existing.scopeType,
        storeIds: existingTargets.map((target) => target.id),
        createdByName: existing.createdByName,
        createdByTitle: existing.createdByTitle,
        revokedAt: now.toISOString(),
        revokedByName: operator.name,
      },
      reason: null,
      operatorId: operator.id,
      operatorName: operator.name,
    });
    return updated!;
  });
  return toDto(row, false, now, existingTargets);
}

/** 发布端：可管理的公告（含未开始/已过期/已撤回；按数据范围：总部全部 / 门店只取自己范围内的） */
export async function listAnnouncementsForManage(): Promise<AnnouncementListResponse> {
  await currentOperator();
  const scope = await resolveStoreScope();
  const rows = await announcementRepo.listForManage({
    allStores: scope.crossStore,
    storeIds: scope.storeIds,
    limit: 100,
  });
  const now = new Date();
  return {
    items: await toDtos(
      rows.map((row) => ({ ...row, read: false })),
      now,
    ),
  };
}

/** 供对齐测试引用的权限码常量 */
export const ANNOUNCEMENT_PUBLISH_PERMISSION: PermissionCode = PERMISSIONS.ANNOUNCEMENT_PUBLISH;
