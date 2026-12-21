/**
 * 权限对齐验证：前端菜单可见性 ↔ 后端接口准入 ↔ PAGE_ACCESS 单一事实源。
 *
 * 三层防线：
 * 1. 矩阵内容精确——防止误加/误删角色（未来加新职能角色时，这里会强制显式登记）；
 * 2. 两端都引用矩阵——防止有人绕过矩阵把角色写死在 routes.ts / *.route.ts；
 * 3. 运行时行为符合矩阵——防止 middleware 挂错、顺序错、矩阵改了但实现没跟上。
 *
 * 边界：运行时只覆盖「有明确角色门槛、前后端一一对应」的五个模块。
 * store / order / kds 靠 resolveStoreScope 按数据范围动态过滤，由各自集成测试的越店用例覆盖；
 * 它们的菜单可见性另由 PAGE_VISIBILITY 做静态守卫，不参与运行时对齐（后端本就没有静态角色门槛）。
 * 跑在真实 PostgreSQL 测试库（restaurant_test）上，文件串行执行。
 */
import request from "supertest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import {
  ALL_ROLE_CODES,
  PAGE_ACCESS,
  PAGE_ACCESS_ENDPOINTS,
  PAGE_VISIBILITY,
  ROLE_CODES,
  STORE_MANAGEMENT_ROLES,
  type PageAccessKey,
  type PageVisibilityKey,
  type RoleCode,
} from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
let seq = 0;

const tokenByRole = new Map<RoleCode, string>();

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

async function login(employeeNo: string, password: string): Promise<string> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200)
    throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data.accessToken as string;
}

/** 建员工 → 首次登录改初始密码 → 用新密码登录，拿到可访问业务接口的令牌。 */
async function newActiveEmployee(name: string, role: RoleCode, storeId?: string): Promise<string> {
  seq += 1;
  const phone = `138${String(Date.now()).slice(-6)}${String(seq).padStart(2, "0")}`;
  const created = await request(app)
    .post("/api/v1/employees")
    .set(auth(tokenByRole.get(ROLE_CODES.SUPER_ADMIN)!))
    .send({
      name,
      phone,
      roles: [role],
      ...(storeId ? { storeId } : {}),
      hireDate: "2026-01-01",
      monthlySalary: 8000,
      initialPassword: "Init@123456",
    });
  expect(created.status).toBe(201);
  const employeeNo = created.body.data.employeeNo as string;
  const first = await login(employeeNo, "Init@123456");
  const changed = await request(app).post("/api/v1/auth/change-password").set(auth(first)).send({
    oldPassword: "Init@123456",
    newPassword: "Active@123456",
  });
  expect(changed.status).toBe(200);
  return login(employeeNo, "Active@123456");
}

beforeAll(async () => {
  await pool.query(
    "TRUNCATE TABLE order_items, orders, store_goods, goods_scope, goods, categories, stores, org_closure, org_units, refresh_tokens, employees RESTART IDENTITY CASCADE",
  );
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [
    seeded.employeeNo,
  ]);
  tokenByRole.set(ROLE_CODES.SUPER_ADMIN, await login(seeded.employeeNo, SUPER_PASSWORD));

  const hq = await seedHq();
  const unit = await request(app)
    .post("/api/v1/store/org-units")
    .set(auth(tokenByRole.get(ROLE_CODES.SUPER_ADMIN)!))
    .send({ code: "PA_STORE", name: "权限对齐测试店", type: "STORE", parentId: hq.id });
  expect(unit.status).toBe(201);
  const store = await request(app)
    .post("/api/v1/store/stores")
    .set(auth(tokenByRole.get(ROLE_CODES.SUPER_ADMIN)!))
    .send({ orgUnitId: unit.body.data.id });
  expect(store.status).toBe(201);
  const storeId = store.body.data.id as string;

  tokenByRole.set(ROLE_CODES.FINANCE, await newActiveEmployee("对齐财务", ROLE_CODES.FINANCE));
  tokenByRole.set(
    ROLE_CODES.STORE_MANAGER,
    await newActiveEmployee("对齐店长", ROLE_CODES.STORE_MANAGER, storeId),
  );
  tokenByRole.set(
    ROLE_CODES.MANAGER,
    await newActiveEmployee("对齐经理", ROLE_CODES.MANAGER, storeId),
  );
  tokenByRole.set(
    ROLE_CODES.HEAD_CHEF,
    await newActiveEmployee("对齐厨师长", ROLE_CODES.HEAD_CHEF, storeId),
  );
  tokenByRole.set(
    ROLE_CODES.DEPUTY_HEAD_CHEF,
    await newActiveEmployee("对齐副厨师长", ROLE_CODES.DEPUTY_HEAD_CHEF, storeId),
  );
  tokenByRole.set(ROLE_CODES.STAFF, await newActiveEmployee("对齐员工", ROLE_CODES.STAFF, storeId));
});

describe("权限对齐：矩阵内容", () => {
  it("每个条目精确等于预期的角色集合，且角色均合法", () => {
    expect([...PAGE_ACCESS.employees]).toEqual([ROLE_CODES.SUPER_ADMIN]);
    expect([...PAGE_ACCESS.financePayroll]).toEqual([ROLE_CODES.FINANCE, ROLE_CODES.SUPER_ADMIN]);
    expect([...PAGE_ACCESS.reportSales]).toEqual([
      ROLE_CODES.FINANCE,
      ROLE_CODES.SUPER_ADMIN,
      ...STORE_MANAGEMENT_ROLES,
    ]);
    // 2026-12-21 收口：售后调整仅超管（财务回归只读账务核对，门店现场走收银台通道）
    expect([...PAGE_ACCESS.orderAdjustments]).toEqual([ROLE_CODES.SUPER_ADMIN]);
    expect([...PAGE_ACCESS.fundsDaily]).toEqual([
      ROLE_CODES.FINANCE,
      ROLE_CODES.SUPER_ADMIN,
      ...STORE_MANAGEMENT_ROLES,
    ]);
    expect([...PAGE_ACCESS.reportCost]).toEqual([ROLE_CODES.FINANCE, ROLE_CODES.SUPER_ADMIN]);
    expect([...PAGE_ACCESS.stockPurchases]).toEqual([
      ROLE_CODES.SUPER_ADMIN,
      ...STORE_MANAGEMENT_ROLES,
    ]);
    expect([...PAGE_ACCESS.stockPurchasesRead]).toEqual([
      ROLE_CODES.SUPER_ADMIN,
      ...STORE_MANAGEMENT_ROLES,
      ROLE_CODES.FINANCE,
    ]);
    expect([...PAGE_ACCESS.stockAdjust]).toEqual([
      ROLE_CODES.SUPER_ADMIN,
      ...STORE_MANAGEMENT_ROLES,
    ]);
    expect([...PAGE_ACCESS.printManagement]).toEqual([
      ROLE_CODES.SUPER_ADMIN,
      ROLE_CODES.STORE_MANAGER,
    ]);
    expect([...PAGE_ACCESS.dailySettlement]).toEqual([
      ROLE_CODES.SUPER_ADMIN,
      ROLE_CODES.STORE_MANAGER,
    ]);
    expect([...PAGE_ACCESS.dailySettlementRead]).toEqual([
      ROLE_CODES.SUPER_ADMIN,
      ROLE_CODES.STORE_MANAGER,
      ROLE_CODES.FINANCE,
    ]);
    expect([...PAGE_ACCESS.diningTables]).toEqual([
      ROLE_CODES.SUPER_ADMIN,
      ROLE_CODES.STORE_MANAGER,
    ]);
    // 门店菜品：上架/下架给门店管理层；改价是更窄的字段级门槛，不含经理
    expect([...PAGE_ACCESS.storeMenuWrite]).toEqual([
      ROLE_CODES.SUPER_ADMIN,
      ...STORE_MANAGEMENT_ROLES,
    ]);
    expect([...PAGE_ACCESS.storeGoodsPrice]).toEqual([
      ROLE_CODES.SUPER_ADMIN,
      ROLE_CODES.STORE_MANAGER,
      ROLE_CODES.HEAD_CHEF,
      ROLE_CODES.DEPUTY_HEAD_CHEF,
    ]);

    for (const [key, roles] of Object.entries(PAGE_ACCESS)) {
      expect(roles.length, `${key} 不能为空`).toBeGreaterThan(0);
      for (const role of roles) {
        expect(ALL_ROLE_CODES, `${key} 含非法角色 ${role}`).toContain(role);
      }
    }
  });

  it("每个矩阵条目都有对应的后端接口路径", () => {
    for (const key of Object.keys(PAGE_ACCESS) as PageAccessKey[]) {
      expect(PAGE_ACCESS_ENDPOINTS[key], `${key} 缺少端点定义`).toBeTruthy();
    }
  });

  it("页面可见性矩阵精确登记每个静态页面的角色门槛", () => {
    expect([...PAGE_VISIBILITY.storeOrg]).toEqual([ROLE_CODES.SUPER_ADMIN]);
    expect([...PAGE_VISIBILITY.storeCategories]).toEqual([ROLE_CODES.SUPER_ADMIN]);
    expect([...PAGE_VISIBILITY.storeGoods]).toEqual([ROLE_CODES.SUPER_ADMIN]);
    expect([...PAGE_VISIBILITY.storeMenu]).toEqual([
      ROLE_CODES.SUPER_ADMIN,
      ...STORE_MANAGEMENT_ROLES,
    ]);
    expect([...PAGE_VISIBILITY.orders]).toEqual([
      ROLE_CODES.SUPER_ADMIN,
      ROLE_CODES.FINANCE,
      ...STORE_MANAGEMENT_ROLES,
    ]);
    expect([...PAGE_VISIBILITY.reportCost]).toEqual([ROLE_CODES.FINANCE, ROLE_CODES.SUPER_ADMIN]);
    // KDS 只读展示：任何登录工号可看（含财务/员工），门店范围由 service 层兜底
    expect([...PAGE_VISIBILITY.kds]).toEqual([...ALL_ROLE_CODES]);
    expect([...PAGE_VISIBILITY.diningTables]).toEqual([
      ROLE_CODES.SUPER_ADMIN,
      ...STORE_MANAGEMENT_ROLES,
    ]);
    expect([...PAGE_VISIBILITY.permissions]).toEqual([ROLE_CODES.SUPER_ADMIN]);
    expect([...PAGE_VISIBILITY.operationLogs]).toEqual([
      ROLE_CODES.SUPER_ADMIN,
      ROLE_CODES.FINANCE,
      ...STORE_MANAGEMENT_ROLES,
    ]);
    // 考勤查询（管理端只读）：总部职能域跨店只读 + 门店管理层本店
    // 顺序与 shared 的 HQ_ROLE_CODES（FINANCE, SUPER_ADMIN）一致
    expect([...PAGE_VISIBILITY.attendance]).toEqual([
      ROLE_CODES.FINANCE,
      ROLE_CODES.SUPER_ADMIN,
      ...STORE_MANAGEMENT_ROLES,
    ]);

    for (const [key, roles] of Object.entries(PAGE_VISIBILITY)) {
      expect(roles.length, `${key} 不能为空`).toBeGreaterThan(0);
      for (const role of roles) {
        expect(ALL_ROLE_CODES, `${key} 含非法角色 ${role}`).toContain(role);
      }
    }
  });
});

describe("权限对齐：防硬编码漂移", () => {
  const read = (relative: string): string =>
    readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

  it("前端 routes.ts 的五个页面 roles 均引用 PAGE_ACCESS", () => {
    const src = read("../../web-management/src/router/routes.ts");
    expect(src).toContain("PAGE_ACCESS.employees");
    expect(src).toContain("PAGE_ACCESS.financePayroll");
    expect(src).toContain("PAGE_ACCESS.reportSales");
    expect(src).toContain("PAGE_ACCESS.orderAdjustments");
    expect(src).toContain("PAGE_ACCESS.fundsDaily");
    expect(src).toContain("PAGE_ACCESS.stockPurchasesRead");
    expect(src).toContain("PAGE_ACCESS.printManagement");
    expect(src).toContain("PAGE_ACCESS.dailySettlementRead");
    // 前端菜单同时挂权限码，与后端 requirePermission 同源（改权限后菜单与接口一致）
    expect(src).toContain("PAGE_ACCESS_PERMISSION");
    expect(src).toContain("POS_ACCESS_PERMISSION");
    // stockAdjust 是库存页内按钮级门槛（无独立路由），其引用由下方后端路由断言与库存页组件保证
  });

  it("routes.ts 的静态页面门槛均引用矩阵，不再硬编码角色数组", () => {
    const src = read("../../web-management/src/router/routes.ts");
    for (const key of Object.keys(PAGE_VISIBILITY) as PageVisibilityKey[]) {
      expect(src, `routes.ts 应引用 PAGE_VISIBILITY.${key}`).toContain(`PAGE_VISIBILITY.${key}`);
    }
    const hardcoded = src
      .split("\n")
      .filter((line) => line.includes("roles: [") && line.includes("ROLE_CODES."));
    expect(hardcoded, "routes.ts 不应直接写角色数组").toEqual([]);
  });

  it("工作台快捷入口与路由同源，不再另写一份角色清单", () => {
    const src = read("../../web-management/src/modules/dashboard/views/StaffWelcome.vue");
    // 快捷入口改为按路由名走守卫同一套判定（router/useCanVisit.ts → canAccessRoute），
    // 与侧边菜单、路由守卫共享一个函数，账号级例外授予/收回自动生效，
    // 因此这里锁定「用 useCanVisit 过滤 + 只写路由名」而不是旧的 PAGE_VISIBILITY 常量清单。
    expect(src).toContain("useCanVisit");
    expect(src).toContain("canVisit(s.name)");
    for (const route of ["orders", "store-menu", "kds", "report-sales"]) {
      expect(src, `快捷入口应引用路由名 ${route}`).toContain(`name: '${route}'`);
    }
    expect(src).not.toContain("STORE_MANAGEMENT_ROLES");
  });

  it("后端路由的功能权限均用 requirePermission 声明权限码，不再用 requireRoles", () => {
    const cases: Array<[string, string]> = [
      ["../src/modules/employee/employee.route.ts", "PERMISSIONS.EMPLOYEE_MANAGE"],
      ["../src/modules/finance/finance.route.ts", "PERMISSIONS.PAYROLL_READ"],
      ["../src/modules/report/report.route.ts", "PERMISSIONS.REPORT_SALES_READ"],
      ["../src/modules/report/report.route.ts", "PERMISSIONS.REPORT_FUNDS_READ"],
      ["../src/modules/report/report.route.ts", "PERMISSIONS.REPORT_COST_READ"],
      ["../src/modules/order/order-adjustment.route.ts", "PERMISSIONS.ORDER_ADJUST_WRITE"],
      ["../src/modules/stock/stock.route.ts", "PERMISSIONS.STOCK_PURCHASE_WRITE"],
      ["../src/modules/stock/stock.route.ts", "PERMISSIONS.STOCK_PURCHASE_READ"],
      ["../src/modules/stock/stock.route.ts", "PERMISSIONS.STOCK_ADJUST_WRITE"],
      ["../src/modules/print/print.route.ts", "PERMISSIONS.PRINT_MANAGE"],
      ["../src/modules/settlement/settlement.route.ts", "PERMISSIONS.SETTLEMENT_LOCK"],
      ["../src/modules/settlement/settlement.route.ts", "PERMISSIONS.SETTLEMENT_READ"],
      ["../src/modules/store/store.route.ts", "PERMISSIONS.TABLE_CONFIG_WRITE"],
      ["../src/modules/store/store.route.ts", "PERMISSIONS.STORE_CONFIG_WRITE"],
      ["../src/modules/store/store.route.ts", "PERMISSIONS.MENU_STORE_WRITE"],
      ["../src/modules/session/table-session.route.ts", "PERMISSIONS.POS_FLOOR_WRITE"],
      ["../src/modules/cash-shift/cash-shift.route.ts", "PERMISSIONS.POS_SHIFT_READ"],
    ];
    for (const [file, token] of cases) {
      expect(read(file), `${file} 应引用 ${token}`).toContain(token);
    }
    // 全域路由不得再出现 requireRoles（实现已收敛到 requirePermission）
    const routeFiles = [
      "employee/employee.route.ts",
      "finance/finance.route.ts",
      "report/report.route.ts",
      "order/order-adjustment.route.ts",
      "stock/stock.route.ts",
      "print/print.route.ts",
      "settlement/settlement.route.ts",
      "store/store.route.ts",
      "session/table-session.route.ts",
      "cash-shift/cash-shift.route.ts",
    ];
    for (const file of routeFiles) {
      expect(read(`../src/modules/${file}`), `${file} 不应再有 requireRoles`).not.toContain(
        "requireRoles",
      );
    }
  });
});

describe("权限对齐：运行时行为", () => {
  const matrix: Array<[PageAccessKey, RoleCode[]]> = [
    ["employees", [...PAGE_ACCESS.employees]],
    ["financePayroll", [...PAGE_ACCESS.financePayroll]],
    ["reportSales", [...PAGE_ACCESS.reportSales]],
    ["orderAdjustments", [...PAGE_ACCESS.orderAdjustments]],
    ["fundsDaily", [...PAGE_ACCESS.fundsDaily]],
    ["reportCost", [...PAGE_ACCESS.reportCost]],
    // B1：采购单 GET 读门槛——财务纳入放行；写门槛（stockPurchases/stockAdjust）由 stock.test.ts 逐角色覆盖
    ["stockPurchasesRead", [...PAGE_ACCESS.stockPurchasesRead]],
    // 打印管理：GET /print/tasks 静态门槛，超管 + 店长放行，其余 403
    ["printManagement", [...PAGE_ACCESS.printManagement]],
    // 日结单读：GET /settlements 门槛含财务；写门槛（dailySettlement）由 settlement.test.ts 逐角色覆盖
    ["dailySettlementRead", [...PAGE_ACCESS.dailySettlementRead]],
  ];

  it("矩阵内角色放行、矩阵外角色 403——全部角色逐一验证", async () => {
    for (const [key, allowed] of matrix) {
      const endpoint = PAGE_ACCESS_ENDPOINTS[key];
      for (const role of ALL_ROLE_CODES) {
        const token = tokenByRole.get(role);
        expect(token, `缺少角色 ${role} 的测试令牌`).toBeTruthy();
        const res = await request(app).get(endpoint).set(auth(token!));
        if (allowed.includes(role)) {
          expect(res.status, `${endpoint} 应放行 ${role}`).toBe(200);
        } else {
          expect(res.status, `${endpoint} 应拒绝 ${role}`).toBe(403);
        }
      }
    }
  });
});
