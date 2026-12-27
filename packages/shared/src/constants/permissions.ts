/**
 * 页面级访问矩阵：前端菜单可见性与后端路由准入的**单一事实源**。
 *
 * 覆盖范围：有明确角色门槛、且前后端一一对应的页面/接口——
 * - 员工管理（后端整路由 requireRoles = SUPER_ADMIN）
 * - 薪资核算（后端整路由 requireRoles = FINANCE / SUPER_ADMIN）
 * - 销售报表（后端整路由 requireRoles = FINANCE / SUPER_ADMIN / 门店管理层）
 * - 售后调整（后端整路由 requireRoles = FINANCE / SUPER_ADMIN）
 * - 资金日报（后端该路由 requireRoles = FINANCE / SUPER_ADMIN / 门店管理层）
 *
 * 不纳入：store / order / kds 这类「登录即可访问、靠 resolveStoreScope 按数据范围过滤」的接口，
 * 它们的权限是动态的（取决于当前用户门店归属），不是静态角色门槛，由各自集成测试的越店用例覆盖。
 * 这些页面的菜单可见性由下面的 PAGE_VISIBILITY 统一登记，不混进本矩阵，避免误导运行时对齐测试。
 * 例外：门店菜品「上架/下架」是 store 模块里仅有的静态角色门槛（路由级 storeMenuWrite），在此显式登记；
 * 「改价 / 沽清」同属 PATCH 路由，按权限码在 service 内做字段级判定（菜单维护 or 前厅），不进本矩阵。
 *
 * 前端 routes.ts 的 meta.roles 与后端各路由的 requireRoles 均引用本矩阵，
 * 新增职能角色时改一处即可，杜绝两端白名单漂移。
 */
import { ALL_ROLE_CODES, ROLE_CODES, STORE_MANAGEMENT_ROLES, type RoleCode } from "./roles.js";

export const PAGE_ACCESS = {
  /** 员工管理：仅超管 */
  employees: Object.freeze([ROLE_CODES.SUPER_ADMIN] as readonly RoleCode[]),
  /** 薪资核算：财务 + 超管 */
  financePayroll: Object.freeze([ROLE_CODES.FINANCE, ROLE_CODES.SUPER_ADMIN] as readonly RoleCode[]),
  /** 销售报表：财务 + 超管 + 门店管理层 */
  reportSales: Object.freeze(
    [ROLE_CODES.FINANCE, ROLE_CODES.SUPER_ADMIN, ...STORE_MANAGEMENT_ROLES] as readonly RoleCode[],
  ),
  /** 售后调整：资金敏感操作，2026-12-21 收口为仅超管（财务只读、回归账务核对，不再走管理端售后通道）；
   *  门店现场售后走收银台通道（pos:cashier:write + pos:refund:write / pos:void:write），不在此矩阵内 */
  orderAdjustments: Object.freeze([ROLE_CODES.SUPER_ADMIN] as readonly RoleCode[]),
  /** 资金日报：财务 + 超管 + 门店管理层，数据范围仍由 store.scope 控制 */
  fundsDaily: Object.freeze(
    [ROLE_CODES.FINANCE, ROLE_CODES.SUPER_ADMIN, ...STORE_MANAGEMENT_ROLES] as readonly RoleCode[],
  ),
  /** 成本分析：店外管理端只读，财务/超管可见（与 PAGE_VISIBILITY.reportCost 一一对应） */
  reportCost: Object.freeze([ROLE_CODES.FINANCE, ROLE_CODES.SUPER_ADMIN] as readonly RoleCode[]),
  /** 期间费用（直接归属门店）：总部财务录入、超管可改；数据范围由 store.scope 控制（只读白名单财务只能录白名单内的店） */
  expenses: Object.freeze([ROLE_CODES.FINANCE, ROLE_CODES.SUPER_ADMIN] as readonly RoleCode[]),
  /** 门店月度目标（营收 / 食材率 / 人工率 / 净利）：总部财务与超管设定 */
  targets: Object.freeze([ROLE_CODES.FINANCE, ROLE_CODES.SUPER_ADMIN] as readonly RoleCode[]),
  /** 经营总览（店 × 指标一表看全 + 目标达成）：财务/超管跨店，与成本分析同一受众 */
  reportOverview: Object.freeze([ROLE_CODES.FINANCE, ROLE_CODES.SUPER_ADMIN] as readonly RoleCode[]),
  /** 采购入库写（建单/审核）：库存写入口，超管 + 门店管理层（店长/经理/厨师长/副厨师长）；财务不写；数据范围仍由 store.scope 控制 */
  stockPurchases: Object.freeze(
    [ROLE_CODES.SUPER_ADMIN, ...STORE_MANAGEMENT_ROLES] as readonly RoleCode[],
  ),
  /** 采购入库读（列表/详情）：在写角色基础上放开财务，供成本审计追溯来源；数据范围由 store.scope 控制 */
  stockPurchasesRead: Object.freeze(
    [ROLE_CODES.SUPER_ADMIN, ...STORE_MANAGEMENT_ROLES, ROLE_CODES.FINANCE] as readonly RoleCode[],
  ),
  /** 库存盘点调整：库存写入口，超管 + 门店管理层（店长/经理/厨师长/副厨师长）；财务只读，不参与盘账调整 */
  stockAdjust: Object.freeze(
    [ROLE_CODES.SUPER_ADMIN, ...STORE_MANAGEMENT_ROLES] as readonly RoleCode[],
  ),
  /** 打印管理（设备配置 + 任务查询/异常确认/补打审批）：店外管理端，超管 + 店长；数据范围由 store.scope 控制 */
  printManagement: Object.freeze(
    [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.STORE_MANAGER] as readonly RoleCode[],
  ),
  /** 桌台档案配置写（新增/修改桌台）：门店前厅配置，超管 + 店长；读走 store.scope，桌面端只读消费 */
  diningTables: Object.freeze(
    [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.STORE_MANAGER] as readonly RoleCode[],
  ),
  /** 门店菜品上架/下架（配置态增删门店菜单）：总部可维护，门店由管理层开通；数据范围由 store.scope 控制 */
  storeMenuWrite: Object.freeze(
    [ROLE_CODES.SUPER_ADMIN, ...STORE_MANAGEMENT_ROLES] as readonly RoleCode[],
  ),
  /**
   * 门店改价（字段级门槛，挂 PATCH 门店菜品的 price 字段，不是整条路由）：
   * 资金口径，比「菜单维护」更窄——经理可上下架/沽清但不参与定价；沽清只改 status，不走本门槛。
   */
  storeGoodsPrice: Object.freeze(
    [
      ROLE_CODES.SUPER_ADMIN,
      ROLE_CODES.STORE_MANAGER,
      ROLE_CODES.HEAD_CHEF,
      ROLE_CODES.DEPUTY_HEAD_CHEF,
    ] as readonly RoleCode[],
  ),

  /** 日结锁定/反结写（资金闸门）：超管 + 店长；数据范围仍由 store.scope 控制 */
  dailySettlement: Object.freeze(
    [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.STORE_MANAGER] as readonly RoleCode[],
  ),
  /** 日结单读（列表/详情）：在写角色基础上放开财务，供财务核对；数据范围由 store.scope 控制 */
  dailySettlementRead: Object.freeze(
    [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.STORE_MANAGER, ROLE_CODES.FINANCE] as readonly RoleCode[],
  ),
  /**
   * 供应商主数据写（新增/改名/停用）：总部财务与超管维护；
   * 读（GET）放开门店管理层——门店建采购单要选供应商，但不能改主数据。
   */
  suppliers: Object.freeze([ROLE_CODES.FINANCE, ROLE_CODES.SUPER_ADMIN] as readonly RoleCode[]),
  suppliersRead: Object.freeze([
    ROLE_CODES.FINANCE,
    ROLE_CODES.SUPER_ADMIN,
    ...STORE_MANAGEMENT_ROLES,
  ] as readonly RoleCode[]),
  /** 应付账款（看欠款 / 登记付款）：总部财务与超管；数据范围由 store.scope 控制 */
  payables: Object.freeze([ROLE_CODES.FINANCE, ROLE_CODES.SUPER_ADMIN] as readonly RoleCode[]),
} as const;

export type PageAccessKey = keyof typeof PAGE_ACCESS;

/** 页面访问入口 → 后端接口路径（供对齐测试与文档引用，避免各处硬编码路径）。 */
export const PAGE_ACCESS_ENDPOINTS: Record<PageAccessKey, string> = {
  employees: "/api/v1/employees",
  financePayroll: "/api/v1/finance/payroll",
  reportSales: "/api/v1/reports/sales",
  orderAdjustments: "/api/v1/order-adjustments",
  fundsDaily: "/api/v1/reports/funds-daily",
  reportCost: "/api/v1/reports/cost",
  expenses: "/api/v1/expenses",
  targets: "/api/v1/targets",
  reportOverview: "/api/v1/reports/overview",
  stockPurchases: "/api/v1/stock/purchases",
  stockPurchasesRead: "/api/v1/stock/purchases",
  /** 库存盘点（盘点单）：桌面端录入 + 管理端核对，同用本码；数据范围由 store.scope 控制 */
  stockAdjust: "/api/v1/stock/inventory-counts",
  printManagement: "/api/v1/print/tasks",
  diningTables: "/api/v1/store/stores/:storeId/tables",
  storeMenuWrite: "/api/v1/store/stores/:storeId/goods",
  // 改价与上架同属 PATCH 路由，字段级判定在 service 内，这里登记它的端点便于审计
  storeGoodsPrice: "/api/v1/store/stores/:storeId/goods/:goodsId",
  dailySettlement: "/api/v1/settlements",
  dailySettlementRead: "/api/v1/settlements",
  suppliers: "/api/v1/suppliers",
  suppliersRead: "/api/v1/suppliers",
  payables: "/api/v1/payables",
};

/**
 * 页面可见性矩阵：纯前端菜单与快捷入口的静态角色门槛。
 *
 * 与 PAGE_ACCESS 的区别：这些页面的后端接口没有静态 requireRoles，而是靠
 * authenticate + resolveStoreScope 按数据范围动态过滤。把它们放进 PAGE_ACCESS
 * 会让运行时对齐测试误以为后端存在同样的角色门槛。
 *
 * 单独成表不是为了多一份清单，而是为了让「谁能看到哪个页面」只有一处可改：
 * routes.ts 的 meta.roles 与工作台快捷入口都引用这里，不再各写一份角色数组。
 *
 * 注意：考勤查询（管理端只读）不在本矩阵——它按「权限码 PERMISSIONS.ATTENDANCE_READ ∧ 总部职能域（roleDomain: HQ）」准入：
 * 考勤由门店管理，管理端按职能负责，当前总部尚无负责考勤的职能角色（未来「总部-人事」）；该职能落地并被授予
 * attendance:read 后管理端页面自动出现。门店管理层虽持 attendance:read，但属门店职能域，不进管理端考勤查询页。
 */
export const PAGE_VISIBILITY = {
  /** 组织与门店：总部配置，仅超管 */
  storeOrg: Object.freeze([ROLE_CODES.SUPER_ADMIN] as readonly RoleCode[]),
  /** 门店风格与品牌：总部统一治理（主题/模板/品牌素材/公告/发布回滚），仅超管 */
  consumerBrand: Object.freeze([ROLE_CODES.SUPER_ADMIN] as readonly RoleCode[]),
  /** 商品分类：总部配置，仅超管 */
  storeCategories: Object.freeze([ROLE_CODES.SUPER_ADMIN] as readonly RoleCode[]),
  /** 品牌商品库：总部配置，仅超管 */
  storeGoods: Object.freeze([ROLE_CODES.SUPER_ADMIN] as readonly RoleCode[]),
  /** 门店菜品：总部可看，门店管理层看本店（数据范围由后端控制） */
  storeMenu: Object.freeze(
    [ROLE_CODES.SUPER_ADMIN, ...STORE_MANAGEMENT_ROLES] as readonly RoleCode[],
  ),
  /** 订单管理：超管/财务跨店，门店管理层本店 */
  orders: Object.freeze(
    [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.FINANCE, ...STORE_MANAGEMENT_ROLES] as readonly RoleCode[],
  ),
  /** 成本分析：店外管理端只读（真实加权成本来自库存业务事件），仅财务与超管可见 */
  reportCost: Object.freeze([ROLE_CODES.FINANCE, ROLE_CODES.SUPER_ADMIN] as readonly RoleCode[]),
  /** 经营总览：总部跨店一表看全（营收 / 成本 / 期间费用 / 净利 / 目标达成），财务与超管可见 */
  reportOverview: Object.freeze([ROLE_CODES.FINANCE, ROLE_CODES.SUPER_ADMIN] as readonly RoleCode[]),
  /** 期间费用录入：费用直接归属门店，总部财务与超管维护（门店账号不参与，避免自报费用） */
  expenses: Object.freeze([ROLE_CODES.FINANCE, ROLE_CODES.SUPER_ADMIN] as readonly RoleCode[]),
  /** 供应商主数据：总部财务与超管维护（门店只在采购单选，不进管理端该页） */
  suppliers: Object.freeze([ROLE_CODES.FINANCE, ROLE_CODES.SUPER_ADMIN] as readonly RoleCode[]),
  /** 应付账款：总部财务与超管看欠款 / 登记付款（门店不参与付款，避免门店自报已付） */
  payables: Object.freeze([ROLE_CODES.FINANCE, ROLE_CODES.SUPER_ADMIN] as readonly RoleCode[]),
  /** 库存台账：超管/财务跨店只读，门店管理层本店可见（数据范围由后端控制） */
  stockInventories: Object.freeze(
    [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.FINANCE, ...STORE_MANAGEMENT_ROLES] as readonly RoleCode[],
  ),
  /** 桌台管理：超管 + 门店管理层（写门槛另见 PAGE_ACCESS.diningTables，财务不参与前厅配置） */
  diningTables: Object.freeze(
    [ROLE_CODES.SUPER_ADMIN, ...STORE_MANAGEMENT_ROLES] as readonly RoleCode[],
  ),
  /**
   * 后厨大屏：任何登录工号可看（KDS 信息可公开，是顾客订单与后厨的桥梁）。
   * 功能权限由 PERMISSIONS.KDS_ACCESS 在 route 层判定；这里仅作前端入口可见性，
   * 全员可见；"看哪些门店"由 service 层 resolveStoreScope 数据范围兜底。
   */
  kds: Object.freeze([...ALL_ROLE_CODES] as readonly RoleCode[]),
  /** 权限配置：店外管理端可配置矩阵，超管可见（运行时有效权限集由后端两张配置表计算） */
  permissions: Object.freeze([ROLE_CODES.SUPER_ADMIN] as readonly RoleCode[]),
  /** 操作日志：审计留痕查询，超管/财务跨店、门店管理层本店（数据范围由后端控制） */
  operationLogs: Object.freeze(
    [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.FINANCE, ...STORE_MANAGEMENT_ROLES] as readonly RoleCode[],
  ),
} as const;

export type PageVisibilityKey = keyof typeof PAGE_VISIBILITY;

/**
 * web 管理端「门店菜品」页的写入门槛（入口收口，不改权限码）。
 *
 * 门店经营层（售价、上下架、沽清、规格、可售时段、套餐、做法差异）的唯一写入口是 desktop
 * 店长工作台（店长，本店高频）；web 的「门店菜品」页只留总部菜品管理员（超管）写，
 * 门店管理层在 web 仍可看本店菜单但只读。
 *
 * 注意：权限码（menu:store:write / menu:price:write）默认仍授予门店管理层——desktop 店长
 * 工作台走同一套接口，不能收窄后端门槛。这里是前端入口收口；后端已同步补来源硬拦：
 * 桌面端登录会话（client=desktop-cashier）签发的 access token 带 src="desktop-workbench"，
 * 门店菜品写接口要求 权限码 ∧（SUPER_ADMIN ∨ src=desktop-workbench），web 令牌一律 403
 * （API：requireStoreMenuWrite / assertStoreMenuWriteSource，见基线文档 §1 规则 4）。
 */
export const WEB_STORE_MENU_WRITE_ROLES = Object.freeze([
  ROLE_CODES.SUPER_ADMIN,
] as readonly RoleCode[]);

/**
 * 收银台（desktop）操作权限矩阵（D6：不新增角色，按门店职能线划分）。
 * 与 PAGE_ACCESS 一样是前后端共用的单一事实源，desktop 路由 meta.roles 与按钮显隐均引用这里。
 */
export const POS_ACCESS = {
  /** 开台 / 换桌 / 并台 / 点单：门店管理层 + 员工（服务员可开台点单） */
  floor: Object.freeze([...STORE_MANAGEMENT_ROLES, ROLE_CODES.STAFF] as readonly RoleCode[]),
  /**
   * 收款 / 结账 / 清台 / 交班：店长 + 经理（前厅管理线）。
   *
   * 2026-12-25 用户口径：收银台是「门店现场行为」，超管**不能**在这里收款，只在收银台监管查看
   * （开台/点单同属现场行为，`floor` 同样不含超管）。不要把 SUPER_ADMIN 加进本矩阵来「修」
   * 按钮置灰——收银台按「无门店写权限 + 持 shiftRead」判定只读监管并从 UI 说明原因
   * （`apps/desktop-cashier/src/modules/auth/pos-access.ts`）；跨店交班记录只读走管理端页面。
   */
  cashier: Object.freeze([ROLE_CODES.STORE_MANAGER, ROLE_CODES.MANAGER] as readonly RoleCode[]),
  /** 经营概况：门店管理层可见（STAFF 不看经营数字） */
  dashboard: Object.freeze([...STORE_MANAGEMENT_ROLES] as readonly RoleCode[]),
  /** 交班记录只读：收银线 + 财务/超管 */
  shiftRead: Object.freeze(
    [
      ROLE_CODES.STORE_MANAGER,
      ROLE_CODES.MANAGER,
      ROLE_CODES.FINANCE,
      ROLE_CODES.SUPER_ADMIN,
    ] as readonly RoleCode[],
  ),
} as const;

export type PosAccessKey = keyof typeof POS_ACCESS;
