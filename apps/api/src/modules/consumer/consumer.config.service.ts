/**
 * 门店级顾客扫码点单配置：
 * - 默认值：总开关关闭、允许自助开台、正常接单；未配置的门店按默认值返回；
 * - 读：按 store.scope 数据范围；
 * - 写（分层负责）：
 *   · 总部（STORE_CONFIG_WRITE，超管）：主题、模板、强调色、Logo/封面/主标题、公告与开放开关，
 *     保存即发布并生成一条全量配置快照，可按历史版本回滚；
 *   · 门店（POS_CASHIER_WRITE，店长/经理）：仅开放/接单/自助开台三个运营快捷开关，
 *     品牌与视觉配置一律由总部管理后台维护；
 * - 每次变更写操作日志（before/after 全量配置）。
 */
import {
  ERROR_CODES,
  PERMISSIONS,
  STORE_CONSUMER_SETTINGS_DEFAULTS,
  consumerSettingsSnapshotSchema,
  type ConsumerSettingsRevision,
  type ConsumerSettingsRevisionSource,
  type ConsumerSettingsSnapshot,
  type RollbackStoreConsumerSettingsInput,
  type StoreConsumerSettings,
  type UpdateStoreConsumerSettingsInput,
} from "@restaurant/shared";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { getContext } from "../../core/context/als.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { db } from "../../infra/db/client.js";
import { employeeRepo } from "../employee/employee.repo.js";
import { recordOperationLogTx } from "../operation-log/operation-log.recorder.js";
import { emitConsumerStoreUpdated } from "../../infra/socket/socket.gateway.js";
import { assertPermission, assertStoreInScope, requireWritable, resolveStoreScope } from "../store/store.scope.js";
import { storeRepo } from "../store/store.repo.js";
import { storeConsumerSettings, storeConsumerSettingsRevisions, type StoreConsumerSettingsRow } from "./consumer.table.js";

const BRAND_FIELD_KEYS = [
  "inquiryEnabled",
  "announcement",
  "themePreset",
  "templateKey",
  "logoUrl",
  "coverUrl",
  "heroTitle",
  "accentColor",
] as const;

export function mapStoreConsumerSettingsRow(
  storeId: string,
  row: StoreConsumerSettingsRow | null,
): StoreConsumerSettings {
  if (!row) {
    return {
      storeId,
      ...STORE_CONSUMER_SETTINGS_DEFAULTS,
      updatedAt: null,
    };
  }
  return {
    storeId,
    orderingEnabled: row.orderingEnabled,
    acceptingOrders: row.acceptingOrders,
    allowSelfOpen: row.allowSelfOpen,
    inquiryEnabled: row.inquiryEnabled,
    announcement: row.announcement,
    themePreset: (row.themePreset as StoreConsumerSettings["themePreset"]) ?? "CLASSIC",
    templateKey: (row.templateKey as StoreConsumerSettings["templateKey"]) ?? "QUICK_ORDER",
    logoUrl: row.logoUrl ?? null,
    coverUrl: row.coverUrl ?? null,
    heroTitle: row.heroTitle ?? null,
    accentColor: row.accentColor ?? null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function normalizeText(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function toSnapshot(settings: StoreConsumerSettings): ConsumerSettingsSnapshot {
  return {
    orderingEnabled: settings.orderingEnabled,
    acceptingOrders: settings.acceptingOrders,
    allowSelfOpen: settings.allowSelfOpen,
    inquiryEnabled: settings.inquiryEnabled,
    announcement: settings.announcement,
    themePreset: settings.themePreset,
    templateKey: settings.templateKey,
    logoUrl: settings.logoUrl,
    coverUrl: settings.coverUrl,
    heroTitle: settings.heroTitle,
    accentColor: settings.accentColor,
  };
}

function buildNextSnapshot(
  before: StoreConsumerSettings,
  input: UpdateStoreConsumerSettingsInput,
): ConsumerSettingsSnapshot {
  return {
    orderingEnabled: input.orderingEnabled ?? before.orderingEnabled,
    acceptingOrders: input.acceptingOrders ?? before.acceptingOrders,
    allowSelfOpen: input.allowSelfOpen ?? before.allowSelfOpen,
    inquiryEnabled: input.inquiryEnabled ?? before.inquiryEnabled,
    announcement:
      input.announcement === undefined
        ? before.announcement
        : input.announcement === null
          ? null
          : input.announcement.trim() || null,
    themePreset: input.themePreset ?? before.themePreset,
    templateKey: input.templateKey ?? before.templateKey,
    logoUrl: input.logoUrl === undefined ? before.logoUrl : normalizeText(input.logoUrl),
    coverUrl: input.coverUrl === undefined ? before.coverUrl : normalizeText(input.coverUrl),
    heroTitle: input.heroTitle === undefined ? before.heroTitle : normalizeText(input.heroTitle),
    accentColor:
      input.accentColor === undefined
        ? before.accentColor
        : input.accentColor === null
          ? null
          : input.accentColor.toUpperCase(),
  };
}

function hasPermission(code: string): boolean {
  return Boolean(getContext().permissions?.has(code as never));
}

/**
 * 字段级权限：
 * - 总部（STORE_CONFIG_WRITE）可写全部字段；
 * - 门店（POS_CASHIER_WRITE）仅可写运营快捷开关，携带任何品牌/视觉字段直接 403。
 */
function assertSettingsFieldPermissions(input: UpdateStoreConsumerSettingsInput): boolean {
  const canBrand = hasPermission(PERMISSIONS.STORE_CONFIG_WRITE);
  const canOps = hasPermission(PERMISSIONS.POS_CASHIER_WRITE);
  if (!canBrand && !canOps) {
    throw new BusinessError(
      ERROR_CODES.FORBIDDEN,
      "无顾客扫码点单设置权限（需店长/经理或超管）",
      403,
    );
  }
  if (!canBrand) {
    const hasBrandField = BRAND_FIELD_KEYS.some((key) => input[key] !== undefined);
    if (hasBrandField) {
      throw new BusinessError(
        ERROR_CODES.FORBIDDEN,
        "主题、布局模板、公告与品牌素材由总部管理后台统一配置；门店仅可调整开放、接单与自助开台开关",
        403,
      );
    }
  }
  return canBrand;
}

/** 内部读取（不校验员工数据范围）：公开顾客接口与员工接口共用 */
export async function loadStoreConsumerSettings(storeId: string): Promise<StoreConsumerSettings> {
  const [row] = await db
    .select()
    .from(storeConsumerSettings)
    .where(eq(storeConsumerSettings.storeId, storeId))
    .limit(1);
  return mapStoreConsumerSettingsRow(storeId, row ?? null);
}

/** 员工读取：须在门店数据范围内 */
export async function getStoreConsumerSettings(storeId: string): Promise<StoreConsumerSettings> {
  const scope = await resolveStoreScope();
  assertStoreInScope(scope, storeId);
  return loadStoreConsumerSettings(storeId);
}

/** 总部概览：当前数据范围内全部门店的顾客配置（未配置门店返回默认值） */
export async function listStoreConsumerSettings(): Promise<StoreConsumerSettings[]> {
  const scope = await resolveStoreScope();
  const storeRows = scope.crossStore
    ? await storeRepo.listAll()
    : await storeRepo.listByIds(scope.storeIds);
  if (storeRows.length === 0) return [];
  const ids = storeRows.map((s) => s.id);
  const rows = await db
    .select()
    .from(storeConsumerSettings)
    .where(inArray(storeConsumerSettings.storeId, ids));
  const byStore = new Map(rows.map((r) => [r.storeId, r]));
  return storeRows.map((s) => mapStoreConsumerSettingsRow(s.id, byStore.get(s.id) ?? null));
}

async function currentOperatorStore(storeId: string) {
  const ctx = getContext();
  if (!ctx.userId) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "无法识别当前操作人", 401);
  const operator = await employeeRepo.findById(ctx.userId);
  if (!operator) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "当前员工不存在或已注销", 401);
  const store = await storeRepo.findById(storeId);
  if (!store) throw new BusinessError(ERROR_CODES.NOT_FOUND, "门店不存在", 404);
  return { operator, store };
}

/** 写入配置并追加发布记录（同事务）；所有字段写入前已由调用方完成权限与规范化 */
async function persistSettingsSnapshot(
  storeId: string,
  storeName: string,
  operator: { id: string; name: string },
  before: StoreConsumerSettings,
  snapshot: ConsumerSettingsSnapshot,
  source: ConsumerSettingsRevisionSource,
  reason: string | null,
): Promise<StoreConsumerSettings> {
  const now = new Date();
  const row = await db.transaction(async (tx) => {
    // 同一门店的配置写入串行化，保证版本号连续且不丢更新
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${storeId}::text))`);
    const [saved] = await tx
      .insert(storeConsumerSettings)
      .values({
        storeId,
        ...snapshot,
        updatedBy: operator.id,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: storeConsumerSettings.storeId,
        set: { ...snapshot, updatedBy: operator.id, updatedAt: now },
      })
      .returning();
    if (!saved) throw new Error("保存顾客点单配置失败");

    const [maxRow] = await tx
      .select({ maxVersion: sql<number>`coalesce(max(${storeConsumerSettingsRevisions.version}), 0)` })
      .from(storeConsumerSettingsRevisions)
      .where(eq(storeConsumerSettingsRevisions.storeId, storeId));
    const version = Number(maxRow?.maxVersion ?? 0) + 1;
    await tx.insert(storeConsumerSettingsRevisions).values({
      storeId,
      version,
      snapshot,
      source,
      operatorId: operator.id,
      operatorName: operator.name,
      note: reason,
    });

    await recordOperationLogTx(tx, {
      storeId,
      action: "CONSUMER_CONFIG_CHANGE",
      targetType: "OTHER",
      targetId: storeId,
      targetLabel: `${storeName}·顾客点单配置`,
      before: toSnapshot(before),
      after: snapshot,
      reason,
      operatorId: operator.id,
      operatorName: operator.name,
    });
    return saved;
  });
  return mapStoreConsumerSettingsRow(storeId, row);
}

/** 员工修改：总部可写全部字段；门店仅可写运营快捷开关；记录发布版本与操作日志 */
export async function updateStoreConsumerSettings(
  storeId: string,
  input: UpdateStoreConsumerSettingsInput,
): Promise<StoreConsumerSettings> {
  const scope = await resolveStoreScope();
  requireWritable(scope);
  assertStoreInScope(scope, storeId);
  const canBrand = assertSettingsFieldPermissions(input);
  const { operator, store } = await currentOperatorStore(storeId);
  const before = await loadStoreConsumerSettings(storeId);
  const next = buildNextSnapshot(before, input);
  const saved = await persistSettingsSnapshot(
    storeId,
    store.name,
    operator,
    before,
    next,
    canBrand ? "HQ" : "STORE",
    null,
  );
  // 事务已提交：通知本店全部在线顾客壳（H5 与各端小程序同房间，同一事件口径）
  emitConsumerStoreUpdated(storeId);
  return saved;
}

function mapRevisionRow(row: typeof storeConsumerSettingsRevisions.$inferSelect): ConsumerSettingsRevision {
  const parsed = consumerSettingsSnapshotSchema.safeParse(row.snapshot);
  const snapshot = parsed.success ? parsed.data : { ...STORE_CONSUMER_SETTINGS_DEFAULTS };
  return {
    id: row.id,
    storeId: row.storeId,
    version: row.version,
    snapshot,
    source: (row.source as ConsumerSettingsRevisionSource) ?? "HQ",
    operatorName: row.operatorName,
    note: row.note,
    createdAt: row.createdAt.toISOString(),
  };
}

/** 发布历史：按版本倒序返回最近 50 条 */
export async function listConsumerSettingsRevisions(
  storeId: string,
): Promise<ConsumerSettingsRevision[]> {
  const scope = await resolveStoreScope();
  assertStoreInScope(scope, storeId);
  const rows = await db
    .select()
    .from(storeConsumerSettingsRevisions)
    .where(eq(storeConsumerSettingsRevisions.storeId, storeId))
    .orderBy(desc(storeConsumerSettingsRevisions.version))
    .limit(50);
  return rows.map(mapRevisionRow);
}

/** 回滚到指定历史版本（仅总部）：把历史快照作为新版本重新发布并写审计日志 */
export async function rollbackStoreConsumerSettings(
  storeId: string,
  input: RollbackStoreConsumerSettingsInput,
): Promise<StoreConsumerSettings> {
  const scope = await resolveStoreScope();
  requireWritable(scope);
  assertStoreInScope(scope, storeId);
  assertPermission("仅总部可回滚门店顾客端配置", PERMISSIONS.STORE_CONFIG_WRITE);
  const { operator, store } = await currentOperatorStore(storeId);
  const [revision] = await db
    .select()
    .from(storeConsumerSettingsRevisions)
    .where(
      and(
        eq(storeConsumerSettingsRevisions.id, input.revisionId),
        eq(storeConsumerSettingsRevisions.storeId, storeId),
      ),
    )
    .limit(1);
  if (!revision) throw new BusinessError(ERROR_CODES.NOT_FOUND, "配置版本不存在", 404);
  const parsed = consumerSettingsSnapshotSchema.safeParse(revision.snapshot);
  if (!parsed.success) {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "历史版本快照无效，无法回滚", 400);
  }
  const before = await loadStoreConsumerSettings(storeId);
  const saved = await persistSettingsSnapshot(
    storeId,
    store.name,
    operator,
    before,
    parsed.data,
    "ROLLBACK",
    `回滚至 v${revision.version}`,
  );
  emitConsumerStoreUpdated(storeId);
  return saved;
}
