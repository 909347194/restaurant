/**
 * 门店数据范围工具：把「当前登录者」解析成可访问的门店 ID 集合。
 * 规则（与《组织与权限设计》一致）：
 * - 超级管理员：全部门店（可操作）；
 * - 财务：全部门店（仅报表/账务读，本模块暂无财务专用入口，按只读处理）；
 * - 总部其他职能：无门店归属 → 空集合（拒绝，不退化成查全部）；
 * - 门店职能线：以所属组织单元为根的子树内门店（配置时闭包已展开，请求时 O(1) 查）。
 * 硬规则：返回空集合时调用方必须拒绝，不得查全部。
 */
import { ROLE_CODES, type PermissionCode, type RoleCode } from "@restaurant/shared";
import { getContext } from "../../core/context/als.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { ERROR_CODES } from "@restaurant/shared";
import { orgUnitRepo, storeRepo } from "./store.repo.js";

export interface StoreScope {
  /** 可访问的门店 ID 集合；空表示无门店数据权限 */
  storeIds: string[];
  /** 是否拥有跨店权限（超管/财务） */
  crossStore: boolean;
  /**
   * 数据范围是否可写（超管/门店职能线为 true，财务只读为 false）。
   * 注意：这是"数据范围"概念，不是"功能权限"——能否做某个动作由 route 层的
   * requirePermission 判定，不要用它代替功能权限判断（历史上这里混淆导致越权）。
   */
  dataScopeWritable: boolean;
}

/** 从 JWT+ALS 身份解析门店数据范围 */
export async function resolveStoreScope(): Promise<StoreScope> {
  const ctx = getContext();
  const roles = (ctx.roles ?? []) as RoleCode[];
  const isSuper = roles.includes(ROLE_CODES.SUPER_ADMIN);
  const isFinance = roles.includes(ROLE_CODES.FINANCE);

  if (isSuper || isFinance) {
    const all = await storeRepo.listAll();
    return {
      storeIds: all.map((s) => s.id),
      crossStore: true,
      dataScopeWritable: isSuper, // 财务只读，超管可写
    };
  }

  // 门店职能线：以员工所属组织单元为根，取子树下的门店
  // 说明：employee.store_id 指向 stores.id；先由它反查 org_unit_id，再取子树。
  const storeId = ctx.storeId;
  if (!storeId) {
    // 总部职能线但非超管/财务：无门店数据权限，空集合
    return { storeIds: [], crossStore: false, dataScopeWritable: false };
  }

  const ownStore = await storeRepo.findById(storeId);
  if (!ownStore) return { storeIds: [], crossStore: false, dataScopeWritable: false };

  const descendantOrgUnitIds = await orgUnitRepo.descendantIds(ownStore.orgUnitId);
  const scopedStores = await storeRepo.listByOrgUnits(descendantOrgUnitIds);
  return {
    storeIds: scopedStores.map((s) => s.id),
    crossStore: false,
    dataScopeWritable: true,
  };
}

/**
 * 要求写权限：仅只读或确无门店职能时拒绝。
 * 注意不按 storeIds 是否为空判断——超管建第一家门店时集合本就为空，但有权创建。
 */
export function requireWritable(scope: StoreScope): void {
  if (!scope.dataScopeWritable) {
    throw new BusinessError(ERROR_CODES.FORBIDDEN, "无门店数据操作权限", 403);
  }
}

/** 校验目标门店在范围内，否则 403（防止越店操作） */
export function assertStoreInScope(scope: StoreScope, storeId: string): void {
  if (!scope.storeIds.includes(storeId)) {
    throw new BusinessError(ERROR_CODES.FORBIDDEN, "无权操作该门店", 403);
  }
}

/**
 * 字段级功能权限门槛：同一路由内不同字段权限不同时使用（如门店菜品「改价」拦 price，
 * 而「沽清」只改 status 要给前厅）。权限码与角色矩阵同源（PERMISSIONS + ROLE_DIRECT_PERMISSIONS），
 * 是 requirePermission 的 service 内版本——任一命中即通过，不在业务层硬编码角色。
 */
export function assertPermission(message: string, ...allowed: PermissionCode[]): void {
  const owned = getContext().permissions;
  if (!owned || !allowed.some((code) => owned.has(code))) {
    throw new BusinessError(ERROR_CODES.FORBIDDEN, message, 403);
  }
}
