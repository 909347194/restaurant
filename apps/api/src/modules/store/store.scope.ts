/**
 * 门店数据范围工具：把「当前登录者」解析成可访问的门店 ID 集合。
 * 规则（与《组织与权限设计》一致）：
 * - 总部职能域（ROLE_DEFINITIONS.domain = HQ，由 isHqRole 判定，新增总部角色只改角色定义一处）：
 *   · 超级管理员：全部门店（可操作）；
 *   · 非超管总部角色（如财务）：默认全部门店只读；若配置「指定门店范围」（scopeStoreIds）则仅这几家店只读；
 *     跨店写（dataScopeWritable）默认只给超管，未来总部角色要写走权限再授，不在范围层开特例；
 * - 门店职能线：以所属组织单元为根的子树内门店（配置时闭包已展开，请求时 O(1) 查）；
 *   双轨归属：storeId（老，挂具体门店）优先；为空时用 orgUnitId（新，挂业态/区域/门店节点）。
 * - 既非总部域、又无门店归属：零集合（拒绝，不退化成查全部）。
 * 硬规则：
 * - 返回空集合时调用方必须拒绝，不得查全部；
 * - 严格按门店隔离：多业态下烤肉经理只能拿到烤肉子树内门店，火锅店连读都不出现；
 * - 无归属、挂点到 HQ 或节点停用，一律零范围（fail-close），除总部域外无例外；
 * - 白名单生效时 crossStore 强制 false（否则仓储层绕过 storeIds 过滤退回全店）。
 */
import {
  ROLE_CODES,
  isHqRole,
  type OrgUnitStatus,
  type OrgUnitType,
  type PermissionCode,
  type RoleCode,
} from "@restaurant/shared";
import { getContext } from "../../core/context/als.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { ERROR_CODES } from "@restaurant/shared";
import { orgUnitRepo, storeRepo } from "./store.repo.js";

/** 数据范围的授权挂点：权限配置页据此预览「某角色在某挂点下能看哪些店」。 */
export interface StoreScopeAnchor {
  orgUnitId: string;
  type: OrgUnitType;
  status: OrgUnitStatus;
}

export interface StoreScope {
  /** 可访问的门店 ID 集合；空表示无门店数据权限 */
  storeIds: string[];
  /** 授权挂点；null 表示不按挂点限制（超管/财务全店） */
  anchor: StoreScopeAnchor | null;
  /** 是否拥有跨店权限（超管/财务） */
  crossStore: boolean;
  /**
   * 数据范围是否可写（超管/门店职能线为 true，财务只读为 false）。
   * 注意：这是"数据范围"概念，不是"功能权限"——能否做某个动作由 route 层的
   * requirePermission 判定，不要用它代替功能权限判断（历史上这里混淆导致越权）。
   */
  dataScopeWritable: boolean;
}

/** 计算数据范围所需的身份片段（真实请求来自 ALS；预览接口由调用方显式传入）。 */
export interface StoreScopeIdentity {
  roles?: readonly RoleCode[];
  storeId?: string | null;
  orgUnitId?: string | null;
  /** 财务专属可见门店白名单；空表示全店 */
  scopeStoreIds?: readonly string[] | null;
}

/**
 * 纯计算：按身份 + 归属解析门店数据范围，不读 ALS。
 * 权限配置页的「可见门店预览」与真实鉴权共用本函数，保证预览不会与实际行为漂移。
 */
export async function computeStoreScope(identity: StoreScopeIdentity): Promise<StoreScope> {
  const roles = (identity.roles ?? []) as RoleCode[];
  const isSuper = roles.includes(ROLE_CODES.SUPER_ADMIN);
  // 总部职能域（role domain = HQ）：跨店视角；新增总部角色只需改 ROLE_DEFINITIONS，这里自动跟随
  const isHqDomain = roles.some((role) => isHqRole(role));

  if (isHqDomain) {
    // 非超管的总部角色若配置了门店白名单（如财务「指定门店范围」）：只看白名单内的店（只读）。
    // 关键：crossStore 必须为 false——仓储层用它决定是否绕过 storeIds 过滤，
    // 若仍为 true，白名单会被忽略、退回全店，隔离形同虚设。
    // 超管始终全店，忽略白名单（防止兼财务角色时被错误限权）
    const whitelist = !isSuper ? (identity.scopeStoreIds ?? []) : [];
    if (whitelist.length > 0) {
      const scoped = await storeRepo.listByIds([...whitelist]);
      return {
        storeIds: scoped.map((s) => s.id),
        anchor: null, // 白名单是显式门店集合，不是组织挂点
        crossStore: false,
        dataScopeWritable: false, // 财务始终只读
      };
    }
    const all = await storeRepo.listAll();
    return {
      storeIds: all.map((s) => s.id),
      anchor: null, // 全局角色不按挂点限制
      crossStore: true,
      dataScopeWritable: isSuper, // 总部域默认可写只给超管；其他总部角色（财务等）跨店只读
    };
  }

  // 门店职能线：确定「挂点组织节点」，再以其子树为数据范围。
  // 双轨兼容：storeId（老字段）优先；为空才用 orgUnitId（新字段）。
  let rootOrgUnitId: string | undefined;
  if (identity.storeId) {
    // 老归属：员工挂具体门店 -> 反查该门店的组织节点。店长挂 STORE 节点，子树只含自己一店。
    const ownStore = await storeRepo.findById(identity.storeId);
    if (!ownStore) return emptyScope();
    rootOrgUnitId = ownStore.orgUnitId;
  } else if (identity.orgUnitId) {
    // 新归属：员工直接挂业态/区域/门店节点，子树内门店即「自己的店」。
    rootOrgUnitId = identity.orgUnitId;
  } else {
    // 无归属且非总部域：零范围，不退化成查全部
    return emptyScope();
  }

  // fail-close 防线：挂点节点须存在、未停用，且不能是总部根。
  // 即使有人绕过 service 把归属写成 HQ，这里也直接零范围，杜绝跨业态全店可见。
  const rootUnit = await orgUnitRepo.findById(rootOrgUnitId);
  if (!rootUnit || rootUnit.status !== "ACTIVE" || rootUnit.type === "HQ") return emptyScope();

  const descendantOrgUnitIds = await orgUnitRepo.descendantIds(rootOrgUnitId);
  const scopedStores = await storeRepo.listByOrgUnits(descendantOrgUnitIds);
  return {
    storeIds: scopedStores.map((s) => s.id),
    anchor: {
      orgUnitId: rootUnit.id,
      type: rootUnit.type as OrgUnitType,
      status: rootUnit.status as OrgUnitStatus,
    },
    crossStore: false,
    dataScopeWritable: true,
  };
}

/** 从 JWT+ALS 身份解析门店数据范围（业务请求统一入口） */
export async function resolveStoreScope(): Promise<StoreScope> {
  return computeStoreScope(getContext());
}

function emptyScope(): StoreScope {
  return { storeIds: [], anchor: null, crossStore: false, dataScopeWritable: false };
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
