/**
 * 门店级顾客扫码点单配置：
 * - 默认值：总开关关闭、允许自助开台、正常接单；未配置的门店按默认值返回；
 * - 员工读：按 store.scope 数据范围；写：可写范围 + 收银线/超管权限 + 操作日志留痕；
 * - 顾客端 resolve / 会话 / 购物车 / 提交订单统一经 loadStoreConsumerSettings 读取。
 */
import {
  ERROR_CODES,
  PERMISSIONS,
  STORE_CONSUMER_SETTINGS_DEFAULTS,
  type StoreConsumerSettings,
  type UpdateStoreConsumerSettingsInput,
} from "@restaurant/shared";
import { eq } from "drizzle-orm";
import { getContext } from "../../core/context/als.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { db } from "../../infra/db/client.js";
import { employeeRepo } from "../employee/employee.repo.js";
import { recordOperationLogTx } from "../operation-log/operation-log.recorder.js";
import { assertPermission, assertStoreInScope, requireWritable, resolveStoreScope } from "../store/store.scope.js";
import { storeRepo } from "../store/store.repo.js";
import { storeConsumerSettings, type StoreConsumerSettingsRow } from "./consumer.table.js";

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

/** 员工修改：可写范围 + 收银线（店长/经理）或超管；记录操作日志 */
export async function updateStoreConsumerSettings(
  storeId: string,
  input: UpdateStoreConsumerSettingsInput,
): Promise<StoreConsumerSettings> {
  const scope = await resolveStoreScope();
  requireWritable(scope);
  assertStoreInScope(scope, storeId);
  assertPermission(
    "无顾客扫码点单设置权限（需店长/经理或超管）",
    PERMISSIONS.POS_CASHIER_WRITE,
    PERMISSIONS.STORE_CONFIG_WRITE,
  );
  const ctx = getContext();
  if (!ctx.userId) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "无法识别当前操作人", 401);
  const operator = await employeeRepo.findById(ctx.userId);
  if (!operator) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "当前员工不存在或已注销", 401);
  const store = await storeRepo.findById(storeId);
  if (!store) throw new BusinessError(ERROR_CODES.NOT_FOUND, "门店不存在", 404);

  const before = await loadStoreConsumerSettings(storeId);
  const now = new Date();
  const next = {
    orderingEnabled: input.orderingEnabled ?? before.orderingEnabled,
    acceptingOrders: input.acceptingOrders ?? before.acceptingOrders,
    allowSelfOpen: input.allowSelfOpen ?? before.allowSelfOpen,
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

  const row = await db.transaction(async (tx) => {
    const [saved] = await tx
      .insert(storeConsumerSettings)
      .values({
        storeId,
        ...next,
        updatedBy: operator.id,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: storeConsumerSettings.storeId,
        set: { ...next, updatedBy: operator.id, updatedAt: now },
      })
      .returning();
    if (!saved) throw new Error("保存顾客点单配置失败");

    // 审计留痕：配置变更影响对外可见状态（是否可扫码点单/暂停接单）
    await recordOperationLogTx(tx, {
      storeId,
      action: "CONSUMER_CONFIG_CHANGE",
      targetType: "OTHER",
      targetId: storeId,
      targetLabel: `${store.name}·顾客点单配置`,
      before: {
        orderingEnabled: before.orderingEnabled,
        acceptingOrders: before.acceptingOrders,
        allowSelfOpen: before.allowSelfOpen,
        announcement: before.announcement,
        themePreset: before.themePreset,
        templateKey: before.templateKey,
        logoUrl: before.logoUrl,
        coverUrl: before.coverUrl,
        heroTitle: before.heroTitle,
        accentColor: before.accentColor,
      },
      after: next,
      reason: null,
      operatorId: operator.id,
      operatorName: operator.name,
    });
    return saved;
  });
  return mapStoreConsumerSettingsRow(storeId, row);
}
