/**
 * RBAC 权限码与角色配置 —— 后端鉴权的单一事实源。
 *
 * 权限码统一 `resource:action` 格式，是最小授权单位（《系统架构设计》7.3）。
 * 本文件提供：
 * 1. PERMISSIONS：全部权限码常量（联合类型 PermissionCode 的载体）；
 * 2. PAGE_ACCESS_PERMISSION / POS_ACCESS_PERMISSION：路由矩阵 → 权限码的映射桥梁；
 * 3. ROLE_DIRECT_PERMISSIONS：由现有矩阵自动反推的直接授权（seed 默认值，保证迁移等价）；
 * 4. ROLE_INHERITS：角色继承边（含店长多父汇聚，等价于"门店角色并集"）。
 *
 * 关键设计：ROLE_DIRECT_PERMISSIONS 不手写，而是从 PAGE_ACCESS / POS_ACCESS 反推——
 * 这样 requireRoles(...PAGE_ACCESS.x) → requirePermission(PAGE_ACCESS_PERMISSION.x)
 * 的迁移严格等价，不会出现"迁移后经理突然看不了报表"的行为漂移。
 *
 * 运行时有效权限集由后端按配置表计算并缓存；这里是"代码里的默认配置"，用于 seed 与测试基线。
 * 改权限优先改配置表，不在这里硬编码业务判断。
 */
import {
  ROLE_CODES,
  ALL_ROLE_CODES,
  ROLE_DEFINITIONS,
  HQ_ROLE_CODES,
  type RoleCode,
} from "./roles.js";
import { PAGE_ACCESS, POS_ACCESS, type PageAccessKey, type PosAccessKey } from "./permissions.js";

/** 全部权限码。联合类型让 requirePermission 的参数获得拼写检查。 */
export const PERMISSIONS = {
  // 人员 / 组织（总部）
  EMPLOYEE_MANAGE: "employee:manage",
  STORE_CONFIG_WRITE: "store:config:write",
  // 财务
  PAYROLL_READ: "payroll:read",
  ORDER_ADJUST_WRITE: "order:adjust:write",
  // 报表
  REPORT_SALES_READ: "report:sales:read",
  REPORT_FUNDS_READ: "report:funds:read",
  REPORT_COST_READ: "report:cost:read",
  REPORT_OVERVIEW_READ: "report:overview:read",
  EXPENSE_MANAGE: "expense:manage",
  TARGET_MANAGE: "target:manage",
  // 供应商主数据（总部维护；门店只读，采购单选供应商用）
  SUPPLIER_MANAGE: "supplier:manage",
  SUPPLIER_READ: "supplier:read",
  // 应付账款（总部财务登记付款、看欠款；门店不写）
  PAYABLE_MANAGE: "payable:manage",
  // 库存 / 采购
  STOCK_PURCHASE_WRITE: "stock:purchase:write",
  STOCK_PURCHASE_READ: "stock:purchase:read",
  STOCK_ADJUST_WRITE: "stock:adjust:write",
  // 门店菜品经营（店长/厨师长/副厨师长）—— 原有 18 处硬编码外的"放太开"漏洞修复用
  MENU_STORE_WRITE: "menu:store:write",
  // 门店改价（资金口径，比菜单维护更窄：经理可维护菜单但不参与定价）
  MENU_PRICE_WRITE: "menu:price:write",
  // 桌台档案配置
  TABLE_CONFIG_WRITE: "table:config:write",
  // 打印管理
  PRINT_MANAGE: "print:manage",
  // 后厨大屏浏览（KDS 是"顾客订单与后厨的桥梁"，信息可公开：任何登录工号可看本店）
  KDS_ACCESS: "kds:access",
  // 排班管理（店长 / 厨师长）：设置本店员工每天的班次与休息（副厨师长经继承获得）
  SCHEDULE_MANAGE: "schedule:manage",
  // 考勤管理·写（店长 / 经理 / 厨师长；副厨师长继承厨师长）：复核异常打卡（未排班/休息日/未做距离校验）+ 给漏打卡员工补卡。
  // 2026-12-22 口径：考勤由门店管理——总部不持写权限（管理端不写入、不介入考勤）
  ATTENDANCE_MANAGE: "attendance:manage",
  // 考勤查看·只读（看板 / 工时汇总）：与 attendance:manage 同归门店管理层（读 / 写两码正交，可单独收回 manage 实现「只看不写」）。
  // 管理端按职能负责考勤：当前总部尚无负责考勤的职能角色（未来「总部-人事」），落地时显式授予该职能；超管 / 财务不默认持有
  ATTENDANCE_READ: "attendance:read",
  // 公告发布（店长 + 总部职能域；Web / App 均可发布，范围由数据范围收口：门店只能发本店）
  ANNOUNCEMENT_PUBLISH: "announcement:publish",
  // 日结
  SETTLEMENT_LOCK: "settlement:lock",
  SETTLEMENT_READ: "settlement:read",
  // 店内操作面（POS_ACCESS，desktop 消费）
  POS_FLOOR_WRITE: "pos:floor:write",
  POS_CASHIER_WRITE: "pos:cashier:write",
  POS_DASHBOARD_READ: "pos:dashboard:read",
  POS_SHIFT_READ: "pos:shift:read",
  // 资金敏感操作（比收银/开台更窄，退款与免单另需经理 PIN 复核）
  POS_REFUND_WRITE: "pos:refund:write",
  POS_VOID_WRITE: "pos:void:write",
  POS_DAILY_WRITE: "pos:daily:write",
} as const;

/** 权限码联合类型（在 constants 定义，auth schema 复用）。 */
export type PermissionCode = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

/** 全部权限码数组（用于 seed 与测试遍历）。 */
export const ALL_PERMISSIONS: readonly PermissionCode[] = Object.values(PERMISSIONS);

/**
 * 路由矩阵 → 权限码映射：迁移期的关键桥梁。
 * requireRoles(...PAGE_ACCESS.x) → requirePermission(PAGE_ACCESS_PERMISSION.x)，二者 seed 同源。
 */
export const PAGE_ACCESS_PERMISSION: Record<PageAccessKey, PermissionCode> = {
  employees: PERMISSIONS.EMPLOYEE_MANAGE,
  financePayroll: PERMISSIONS.PAYROLL_READ,
  reportSales: PERMISSIONS.REPORT_SALES_READ,
  orderAdjustments: PERMISSIONS.ORDER_ADJUST_WRITE,
  fundsDaily: PERMISSIONS.REPORT_FUNDS_READ,
  reportCost: PERMISSIONS.REPORT_COST_READ,
  expenses: PERMISSIONS.EXPENSE_MANAGE,
  targets: PERMISSIONS.TARGET_MANAGE,
  reportOverview: PERMISSIONS.REPORT_OVERVIEW_READ,
  stockPurchases: PERMISSIONS.STOCK_PURCHASE_WRITE,
  stockPurchasesRead: PERMISSIONS.STOCK_PURCHASE_READ,
  stockAdjust: PERMISSIONS.STOCK_ADJUST_WRITE,
  printManagement: PERMISSIONS.PRINT_MANAGE,
  diningTables: PERMISSIONS.TABLE_CONFIG_WRITE,
  storeMenuWrite: PERMISSIONS.MENU_STORE_WRITE,
  storeGoodsPrice: PERMISSIONS.MENU_PRICE_WRITE,
  dailySettlement: PERMISSIONS.SETTLEMENT_LOCK,
  dailySettlementRead: PERMISSIONS.SETTLEMENT_READ,
  suppliers: PERMISSIONS.SUPPLIER_MANAGE,
  suppliersRead: PERMISSIONS.SUPPLIER_READ,
  payables: PERMISSIONS.PAYABLE_MANAGE,
};

export const POS_ACCESS_PERMISSION: Record<PosAccessKey, PermissionCode> = {
  floor: PERMISSIONS.POS_FLOOR_WRITE,
  cashier: PERMISSIONS.POS_CASHIER_WRITE,
  dashboard: PERMISSIONS.POS_DASHBOARD_READ,
  shiftRead: PERMISSIONS.POS_SHIFT_READ,
};

/**
 * 从 PAGE_ACCESS / POS_ACCESS 反推每个角色的直接授权。
 *
 * ⚠️ 改动本函数（尤其「收回某角色已有权限」）必须同时补一条迁移做 `DELETE FROM role_permissions`：
 * `seedRbacConfig` 只增量 INSERT、从不 DELETE，历史库不会自动跟随 shared 的收回；
 * 兜底断言见 `apps/api/test/rbac-default-consistency.test.ts`（迁移 + seed 后 DB 必须与这里逐行相等）。
 * 遍历矩阵每个 key 的放行角色，把对应权限码授予这些角色——与现有运行时行为严格等价。
 * 再叠加两个新增权限码（menu:store:write / store:config:write）。
 */
function buildDirectPermissions(): Record<RoleCode, readonly PermissionCode[]> {
  const map = new Map<RoleCode, Set<PermissionCode>>();
  for (const role of ALL_ROLE_CODES) map.set(role, new Set<PermissionCode>());
  const grant = (role: RoleCode, permission: PermissionCode): void => {
    map.get(role)!.add(permission);
  };

  for (const key of Object.keys(PAGE_ACCESS_PERMISSION) as PageAccessKey[]) {
    const permission = PAGE_ACCESS_PERMISSION[key];
    for (const role of PAGE_ACCESS[key]) grant(role, permission);
  }
  for (const key of Object.keys(POS_ACCESS_PERMISSION) as PosAccessKey[]) {
    const permission = POS_ACCESS_PERMISSION[key];
    for (const role of POS_ACCESS[key]) grant(role, permission);
  }

  // 新增权限码：门店菜品写（矩阵"菜单上下架"= 店长/厨师长/副厨师长，+超管全局）
  for (const role of [
    ROLE_CODES.SUPER_ADMIN,
    ROLE_CODES.STORE_MANAGER,
    ROLE_CODES.HEAD_CHEF,
    ROLE_CODES.DEPUTY_HEAD_CHEF,
  ] as RoleCode[]) {
    grant(role, PERMISSIONS.MENU_STORE_WRITE);
  }
  // 总部配置写：仅超管（由原 18 处硬编码 ROLE_CODES.SUPER_ADMIN 收敛而来）
  grant(ROLE_CODES.SUPER_ADMIN, PERMISSIONS.STORE_CONFIG_WRITE);
  // 公告发布：店长 + 总部职能域（2026-12-21 用户口径：发公告是店长与总部职能人员的功能）。
  // 按 HQ_ROLE_CODES 派生授予：未来新增的总部职能角色自动获得，不需要回来加角色码；
  // 范围由数据范围收口：门店账号只能发本店（单店 STORES），总部域可发全部门店或指定门店。
  for (const role of [...HQ_ROLE_CODES, ROLE_CODES.STORE_MANAGER] as RoleCode[]) {
    grant(role, PERMISSIONS.ANNOUNCEMENT_PUBLISH);
  }

  // 排班管理（用户口径：排班就是店长与厨师长的工作——2026-12-22 再确认「超管本就不应该排班」；
  // 副厨师长经 ROLE_INHERITS 继承厨师长获得，不直接授予。超管属总部职能域、不绑定门店，不授予）
  for (const role of [ROLE_CODES.STORE_MANAGER, ROLE_CODES.HEAD_CHEF] as RoleCode[]) {
    grant(role, PERMISSIONS.SCHEDULE_MANAGE);
  }

  // 考勤（读 + 写）只归门店——店长 / 经理 / 厨师长管本店（副厨师长经 ROLE_INHERITS 继承厨师长获得，不直接授予）。
  // 2026-12-22 口径：
  // - 考勤由门店管理：读（attendance:read，看板 / 工时汇总）与写（attendance:manage，补卡 / 复核）两枚码都授门店管理层，
  //   读接口只认 read、写接口只认 manage——与 stock:purchase:read/write、settlement:read/lock 同口径（权限语义正交，
  //   账号级例外可单独收回 manage 得到「只看不写」）；
  // - 管理端按职能负责考勤：当前总部尚无负责考勤的职能角色（未来「总部-人事」），因此不授予任何总部角色；
  //   该职能角色落地时在这里显式授予它 ATTENDANCE_READ（不要用 HQ_ROLE_CODES 全量派生——超管 / 财务不承担考勤职能）。
  for (const role of [ROLE_CODES.STORE_MANAGER, ROLE_CODES.MANAGER, ROLE_CODES.HEAD_CHEF] as RoleCode[]) {
    grant(role, PERMISSIONS.ATTENDANCE_MANAGE);
    grant(role, PERMISSIONS.ATTENDANCE_READ);
  }

  // 后厨大屏浏览：任何登录工号都可看——授予全部角色。
  // 注意"看哪些门店"不靠本码，而由 service 层 resolveStoreScope 兜底：
  // 门店员工看本店、超管/财务看全部（财务白名单则看白名单），满足"至少看自己门店、超管看全部"。
  for (const role of ALL_ROLE_CODES) grant(role, PERMISSIONS.KDS_ACCESS);

  // 资金敏感操作（比收银/开台更窄）：
  // - 退款/免单：超管 + 店长；POS 收银线原走 pos:cashier:write 的退款能力，现在按资金类型收口到本码，
  //   店长经直接授权持有；普通经理（MANAGER）默认无，改由店长 PIN 复核授权（复核人持本码）。
  // - 退菜：在退款线基础上加前厅管理层（原 pos:floor:write 可退菜），避免堵住前厅现场退菜。
  // - 日结写：与 PAGE_ACCESS.dailySettlement 同口径（超管 + 店长），POS 端独立持有。
  // 售后调整（ORDER_ADJUST_WRITE）2026-12-21 收口为仅超管：财务只读回归账务核对，不再有管理端售后写通道；
  for (const role of [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.STORE_MANAGER] as RoleCode[]) {
    grant(role, PERMISSIONS.POS_REFUND_WRITE);
    grant(role, PERMISSIONS.POS_DAILY_WRITE);
  }
  for (const role of [
    ROLE_CODES.SUPER_ADMIN,
    ROLE_CODES.STORE_MANAGER,
    ROLE_CODES.MANAGER,
    ROLE_CODES.HEAD_CHEF,
    ROLE_CODES.DEPUTY_HEAD_CHEF,
  ] as RoleCode[]) {
    grant(role, PERMISSIONS.POS_VOID_WRITE);
  }

  const result = {} as Record<RoleCode, PermissionCode[]>;
  for (const role of ALL_ROLE_CODES) {
    result[role] = [...map.get(role)!].sort();
  }
  return result;
}

/** 角色直接授权（seed 默认值）：由矩阵反推，保证迁移等价。 */
export const ROLE_DIRECT_PERMISSIONS: Record<RoleCode, readonly PermissionCode[]> =
  buildDirectPermissions();

/**
 * 角色继承边：child 继承 parent 的全部权限（RBAC1）。
 * - 经理/厨师长继承员工；副厨师长继承厨师长（《组织与权限设计》3 节）。
 * - 店长不进单链，用多条边汇聚所有门店角色——等价于"门店角色权限并集 + 独有特权"。
 * - 超管/财务不进门店继承树。
 */
// 继承边由 ROLE_DEFINITIONS.inherits 派生（角色元数据唯一事实源在 roles.ts）：
// 新增/调整角色继承只改 ROLE_DEFINITIONS 一处，seed 与权限基线自动跟随。
export const ROLE_INHERITS: Record<RoleCode, readonly RoleCode[]> = Object.fromEntries(
  ALL_ROLE_CODES.map((role) => [role, ROLE_DEFINITIONS[role].inherits ?? []]),
) as Record<RoleCode, readonly RoleCode[]>;

/**
 * 静态基线：按配置算某角色的有效权限（防环）。
 * 供测试断言与文档对齐——运行时一律走后端 loadPermissions（DB + 缓存）。
 */
export function effectivePermissionsOf(role: RoleCode): Set<PermissionCode> {
  const result = new Set<PermissionCode>();
  const visit = (r: RoleCode, seen: Set<RoleCode>): void => {
    if (seen.has(r)) return;
    seen.add(r);
    for (const p of ROLE_DIRECT_PERMISSIONS[r]) result.add(p);
    for (const parent of ROLE_INHERITS[r]) visit(parent, seen);
  };
  visit(role, new Set<RoleCode>());
  return result;
}

/**
 * 账号级权限例外：不可以委派给个人的权限码（只能由角色提供）。
 *
 * `employee:manage` 是建号/改角色/改权限的入口——一旦能委派给别人，
 * 对方就能建一个超管账号完成彻底提权，等价于把超管权限本身发出去。
 * 因此它只能来自 SUPER_ADMIN 角色，不能出现在 grants 里（revokes 由「超管不配例外」规则覆盖）。
 */
export const NON_DELEGABLE_PERMISSIONS: readonly PermissionCode[] = [PERMISSIONS.EMPLOYEE_MANAGE];

/**
 * 合并「角色基线 + 账号例外」，得到该账号的有效权限集。
 *
 * 规则：`(base ∪ grants) − revokes`。收回后置——即使脏数据里同一码既给又收，
 * 也以「收回」为准（fail-close，宁可少给不可多给）。
 *
 * 前后端共用同一函数：前端用它实时预览「保存后会怎样」，后端用它计算真实
 * `ctx.permissions`，杜绝预览与生效漂移。
 */
export function applyPermissionOverrides(
  base: Iterable<string>,
  grants: readonly string[] = [],
  revokes: readonly string[] = [],
): Set<string> {
  const result = new Set<string>(base);
  for (const permission of grants) result.add(permission);
  for (const permission of revokes) result.delete(permission);
  return result;
}

/**
 * 权限码展示口径：中文名与所属能力分组（配置界面用，不参与鉴权）。
 * 与 PERMISSIONS 同步维护；分组按「能力域 × 作用端」划分，仅用于表格行分组展示。
 */
export const PERMISSION_LABELS: Record<PermissionCode, string> = {
  [PERMISSIONS.EMPLOYEE_MANAGE]: "员工管理",
  [PERMISSIONS.STORE_CONFIG_WRITE]: "总部配置写",
  [PERMISSIONS.PAYROLL_READ]: "薪资核算",
  [PERMISSIONS.ORDER_ADJUST_WRITE]: "售后调整",
  [PERMISSIONS.REPORT_SALES_READ]: "销售报表",
  [PERMISSIONS.REPORT_FUNDS_READ]: "资金日报",
  [PERMISSIONS.REPORT_COST_READ]: "成本分析",
  [PERMISSIONS.REPORT_OVERVIEW_READ]: "经营总览",
  [PERMISSIONS.EXPENSE_MANAGE]: "期间费用录入",
  [PERMISSIONS.TARGET_MANAGE]: "门店目标设定",
  [PERMISSIONS.SUPPLIER_MANAGE]: "供应商维护",
  [PERMISSIONS.SUPPLIER_READ]: "供应商查看",
  [PERMISSIONS.PAYABLE_MANAGE]: "应付账款·付款登记",
  [PERMISSIONS.STOCK_PURCHASE_WRITE]: "采购入库·写",
  [PERMISSIONS.STOCK_PURCHASE_READ]: "采购入库·读",
  [PERMISSIONS.STOCK_ADJUST_WRITE]: "库存盘点调整",
  [PERMISSIONS.MENU_STORE_WRITE]: "门店菜品维护",
  [PERMISSIONS.MENU_PRICE_WRITE]: "门店改价",
  [PERMISSIONS.TABLE_CONFIG_WRITE]: "桌台档案配置",
  [PERMISSIONS.PRINT_MANAGE]: "打印管理",
  [PERMISSIONS.KDS_ACCESS]: "后厨大屏查看",
  [PERMISSIONS.SCHEDULE_MANAGE]: "排班管理",
  [PERMISSIONS.ATTENDANCE_MANAGE]: "考勤管理（补卡/复核）",
  [PERMISSIONS.ATTENDANCE_READ]: "考勤查看（只读）",
  [PERMISSIONS.ANNOUNCEMENT_PUBLISH]: "公告发布",
  [PERMISSIONS.SETTLEMENT_LOCK]: "日结锁定",
  [PERMISSIONS.SETTLEMENT_READ]: "日结单查看",
  [PERMISSIONS.POS_FLOOR_WRITE]: "开台点单",
  [PERMISSIONS.POS_CASHIER_WRITE]: "收款结账",
  [PERMISSIONS.POS_DASHBOARD_READ]: "经营概况",
  [PERMISSIONS.POS_SHIFT_READ]: "交班记录",
  [PERMISSIONS.POS_REFUND_WRITE]: "退款·免单（需复核）",
  [PERMISSIONS.POS_VOID_WRITE]: "退菜",
  [PERMISSIONS.POS_DAILY_WRITE]: "日结锁定·反结",
};

/** 权限分组：按能力域归类（配置界面行分组的依据，顺序即展示顺序）。 */
export const PERMISSION_GROUPS = [
  {
    key: "hq",
    label: "总部配置",
    permissions: [
      PERMISSIONS.EMPLOYEE_MANAGE,
      PERMISSIONS.STORE_CONFIG_WRITE,
      PERMISSIONS.ANNOUNCEMENT_PUBLISH,
    ],
  },
  {
    key: "finance",
    label: "财务与报表",
    permissions: [
      PERMISSIONS.PAYROLL_READ,
      PERMISSIONS.ORDER_ADJUST_WRITE,
      PERMISSIONS.REPORT_SALES_READ,
      PERMISSIONS.REPORT_FUNDS_READ,
      PERMISSIONS.REPORT_COST_READ,
      PERMISSIONS.REPORT_OVERVIEW_READ,
      PERMISSIONS.EXPENSE_MANAGE,
      PERMISSIONS.TARGET_MANAGE,
      PERMISSIONS.PAYABLE_MANAGE,
    ],
  },
  {
    key: "stock",
    label: "库存与采购",
    permissions: [
      PERMISSIONS.STOCK_PURCHASE_READ,
      PERMISSIONS.STOCK_PURCHASE_WRITE,
      PERMISSIONS.STOCK_ADJUST_WRITE,
      PERMISSIONS.SUPPLIER_READ,
      PERMISSIONS.SUPPLIER_MANAGE,
    ],
  },
  {
    key: "store",
    label: "门店经营",
    permissions: [
      PERMISSIONS.MENU_STORE_WRITE,
      PERMISSIONS.MENU_PRICE_WRITE,
      PERMISSIONS.TABLE_CONFIG_WRITE,
      PERMISSIONS.PRINT_MANAGE,
      PERMISSIONS.SETTLEMENT_LOCK,
      PERMISSIONS.SETTLEMENT_READ,
      PERMISSIONS.KDS_ACCESS,
      PERMISSIONS.SCHEDULE_MANAGE,
      PERMISSIONS.ATTENDANCE_MANAGE,
      PERMISSIONS.ATTENDANCE_READ,
    ],
  },
  {
    key: "pos",
    label: "收银台操作",
    permissions: [
      PERMISSIONS.POS_FLOOR_WRITE,
      PERMISSIONS.POS_CASHIER_WRITE,
      PERMISSIONS.POS_DASHBOARD_READ,
      PERMISSIONS.POS_SHIFT_READ,
    ],
  },
  {
    key: "fund",
    label: "资金敏感操作",
    permissions: [
      PERMISSIONS.POS_REFUND_WRITE,
      PERMISSIONS.POS_VOID_WRITE,
      PERMISSIONS.POS_DAILY_WRITE,
    ],
  },
] as const;
