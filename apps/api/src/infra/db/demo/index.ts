/**
 * 演示数据种子（开发 / 联调用，**禁止生产执行**）。
 *
 * 用法（在仓库根目录）：
 *   pnpm -F @restaurant/api run db:seed:demo      # 幂等：先清掉上一批演示数据，再按当前日期重建
 *   bash scripts/dev/expo-tunnel.sh               # 容器重置后自动调用（库里没有任何门店时）
 *
 * 设计取舍：
 * - **不调业务 service，直接写表**：演示数据要「历史订单 / 历史考勤 / 已撤回公告」这些
 *   正常接口不允许写的历史态，走 service 会被状态机与权限拦住；这里只保证满足 DB 约束。
 * - **日期相对今天生成**：容器是无状态的，任何写死日期的演示数据都会在几天后变成「未来考勤」，
 *   所以排班/考勤/订单/公告一律按 `TODAY + offset` 生成，随时跑随时是「最近一周」。
 * - **幂等靠清理口径**：`DEMO_` 前缀 + `139000` 手机号段 + 写死工号 10000000002~15，
 *   只删自己造的东西，不碰真人与真实业务数据（超管 10000000001 由 `db:seed` 负责，不在本脚本处理）。
 * - **写死工号**：文档与真机走查要能直接输工号，所以不用序列随机生成；插完把序列推到最大值之后，
 *   避免之后正常建档撞号。
 */
import { randomUUID } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { eq, inArray, or, sql } from "drizzle-orm";
import { ROLE_CODES } from "@restaurant/shared";
import { hashPassword } from "../../../core/auth/password.js";
import { db, pool } from "../client.js";
import { seedHq } from "../seed.js";
import {
  announcementReads,
  announcements,
  announcementStores,
} from "../../../modules/announcement/announcement.table.js";
import { attendanceRecords } from "../../../modules/attendance/attendance.table.js";
import { storeChatMessages, storeChatReadStates } from "../../../modules/chat/chat.table.js";
import { employees } from "../../../modules/employee/employee.table.js";
import { orderItems, orders } from "../../../modules/order/order.table.js";
import { employeeSchedules } from "../../../modules/schedule/schedule.table.js";
import { tableSessions } from "../../../modules/session/table-session.table.js";
import { storeConsumerSettings } from "../../../modules/consumer/consumer.table.js";
import {
  printPrinters,
  printRoutingRules,
  printSettings,
  printTaskEvents,
  printTasks,
} from "../../../modules/print/print.table.js";
import { expenses } from "../../../modules/expense/expense.table.js";
import {
  inventories,
  inventoryMovements,
  purchaseOrderItems,
  purchaseOrders,
} from "../../../modules/stock/stock.table.js";
import {
  payablePayments,
  payables,
  suppliers,
} from "../../../modules/payable/payable.table.js";
import { storeTargets } from "../../../modules/target/target.table.js";
import { orgClosure, orgUnits, stores } from "../../../modules/store/store.table.js";
import {
  categories,
  diningTables,
  goods,
  goodsScopes,
  storeGoods,
} from "../../../modules/store/store.table.js";
import {
  DEMO_ANNOUNCEMENTS,
  DEMO_CATEGORIES,
  DEMO_CHAT,
  DEMO_CONSUMER_SETTINGS,
  DEMO_EMPLOYEES,
  DEMO_GOODS,
  DEMO_PASSWORD,
  DEMO_REGION,
  DEMO_STORES,
  DEMO_TABLES,
} from "./dataset.js";

/** 演示数据的时间基准：一律用上海时区的「今天」，容器重置后重跑仍然是最近一周 */
const TZ_OFFSET_MS = 8 * 3600 * 1000;

function todayString(): string {
  return new Date(Date.now() + TZ_OFFSET_MS).toISOString().slice(0, 10);
}

function shiftDate(base: string, days: number): string {
  const d = new Date(`${base}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** 上海时区某天某时刻 → 带时区的 Date（DB 是 timestamptz，写入后按 UTC 存） */
function at(dateStr: string, time: string): Date {
  return new Date(`${dateStr}T${time}:00+08:00`);
}

/** 门店周边随机偏移（约 ±80 米），用来生成「在围栏内打卡」的坐标 */
function jitterCoordinate(value: string, meters: number): string {
  const delta = (meters / 111_320) * (Math.random() * 2 - 1);
  return (Number(value) + delta).toFixed(6);
}

/** 角色 → 中文职务（署名用），取最高职务 */
function roleLabel(roles: readonly string[]): string {
  const order: Array<[string, string]> = [
    ["STORE_MANAGER", "店长"],
    ["MANAGER", "前厅经理"],
    ["HEAD_CHEF", "厨师长"],
    ["DEPUTY_HEAD_CHEF", "副厨师长"],
    ["STAFF", "员工"],
  ];
  return order.find(([code]) => roles.includes(code))?.[1] ?? "员工";
}

interface SeededStore {
  id: string;
  orgUnitId: string;
  name: string;
  latitude: string;
  longitude: string;
  index: number;
}

interface SeededEmployee {
  id: string;
  employeeNo: string;
  name: string;
  roles: string[];
  storeIndex: number | null;
}

/**
 * 清理上一批演示数据。
 * 顺序按外键依赖：订单 → 考勤/排班/群聊 → 公告 → 菜单/桌台 → 员工 → 门店 → 组织节点。
 * 全部用「演示口径」过滤，绝不 DELETE 全表，避免误伤真实数据。
 */
export async function resetDemoData(): Promise<void> {
  // 先按「演示口径」收集 id：后续所有删除都基于这些 id，绝不整表 DELETE
  const demoUnitIds = (
    await db
      .select({ id: orgUnits.id })
      .from(orgUnits)
      .where(sql`${orgUnits.code} like 'DEMO\_%'`)
  ).map((r) => r.id);

  const demoStoreIds = demoUnitIds.length
    ? (
        await db
          .select({ id: stores.id })
          .from(stores)
          .where(inArray(stores.orgUnitId, demoUnitIds))
      ).map((r) => r.id)
    : [];

  const demoEmployeeIds = (
    await db
      .select({ id: employees.id })
      .from(employees)
      .where(sql`${employees.phone} like '139000%'`)
  ).map((r) => r.id);

  const demoGoodsIds = (
    await db
      .select({ id: goods.id })
      .from(goods)
      .where(sql`${goods.code} like 'DEMO\_%'`)
  ).map((r) => r.id);

  // 演示公告 = 挂在演示门店上 / 演示员工发的 / 标题命中演示清单（超管发的全公司公告必须靠标题认领，
  // 否则每次重跑都会多出一条，越积越多）
  const demoAnnouncementIds = (
    await db
      .select({ id: announcements.id })
      .from(announcements)
      .where(
        or(
          demoStoreIds.length ? inArray(announcements.storeId, demoStoreIds) : sql`false`,
          demoEmployeeIds.length ? inArray(announcements.createdBy, demoEmployeeIds) : sql`false`,
          inArray(
            announcements.title,
            DEMO_ANNOUNCEMENTS.map((a) => a.title),
          ),
        ),
      )
  ).map((r) => r.id);

  // ---- 1. 交易与历史态（按外键依赖自下而上） ----
  if (demoStoreIds.length) {
    // 期间费用与门店目标挂演示门店（直接归属），先删掉再删门店，否则外键挡住重跑
    await db.delete(expenses).where(inArray(expenses.storeId, demoStoreIds));
    await db.delete(storeTargets).where(inArray(storeTargets.storeId, demoStoreIds));
    await db
      .delete(orderItems)
      .where(
        inArray(
          orderItems.orderId,
          db.select({ id: orders.id }).from(orders).where(inArray(orders.storeId, demoStoreIds)),
        ),
      );
    await db.delete(orders).where(inArray(orders.storeId, demoStoreIds));
    // 库存流水/账面/采购单引用员工与商品，先删掉再删员工/商品，否则外键挡住重跑
    await db.delete(inventoryMovements).where(inArray(inventoryMovements.storeId, demoStoreIds));
    await db.delete(inventories).where(inArray(inventories.storeId, demoStoreIds));
    await db
      .delete(purchaseOrderItems)
      .where(
        inArray(
          purchaseOrderItems.purchaseOrderId,
          db.select({ id: purchaseOrders.id }).from(purchaseOrders).where(inArray(purchaseOrders.storeId, demoStoreIds)),
        ),
      );
    await db.delete(purchaseOrders).where(inArray(purchaseOrders.storeId, demoStoreIds));
    // 打印设备/模板/分厨路由是门店级配置（演示时会在界面上建），清库时一并收掉，
    // 否则 print_printers 的外键会挡住「删门店」，重跑 seed 直接失败。
    const demoTasks = db.select({ id: printTasks.id }).from(printTasks).where(inArray(printTasks.storeId, demoStoreIds));
    await db.delete(printTaskEvents).where(inArray(printTaskEvents.taskId, demoTasks));
    await db.delete(printTasks).where(inArray(printTasks.storeId, demoStoreIds));
    await db.delete(printRoutingRules).where(inArray(printRoutingRules.storeId, demoStoreIds));
    await db.delete(printSettings).where(inArray(printSettings.storeId, demoStoreIds));
    await db.delete(printPrinters).where(inArray(printPrinters.storeId, demoStoreIds));
    await db.delete(attendanceRecords).where(inArray(attendanceRecords.storeId, demoStoreIds));
    await db.delete(employeeSchedules).where(inArray(employeeSchedules.storeId, demoStoreIds));
    await db.delete(storeChatMessages).where(inArray(storeChatMessages.storeId, demoStoreIds));
    await db.delete(storeChatReadStates).where(inArray(storeChatReadStates.storeId, demoStoreIds));
    await db.delete(tableSessions).where(inArray(tableSessions.storeId, demoStoreIds));
    await db.delete(storeGoods).where(inArray(storeGoods.storeId, demoStoreIds));
    await db.delete(diningTables).where(inArray(diningTables.storeId, demoStoreIds));
  }
  if (demoEmployeeIds.length) {
    // 员工被这些表引用（无级联的引用先断开）
    await db
      .delete(attendanceRecords)
      .where(inArray(attendanceRecords.employeeId, demoEmployeeIds));
    await db
      .delete(employeeSchedules)
      .where(inArray(employeeSchedules.employeeId, demoEmployeeIds));
    await db.delete(storeChatMessages).where(inArray(storeChatMessages.senderId, demoEmployeeIds));
    await db
      .delete(announcementReads)
      .where(inArray(announcementReads.employeeId, demoEmployeeIds));
    await db
      .update(orders)
      .set({ paidBy: null, paidByName: null })
      .where(inArray(orders.paidBy, demoEmployeeIds));
    await db
      .update(orders)
      .set({ createdBy: null })
      .where(inArray(orders.createdBy, demoEmployeeIds));
  }

  // ---- 2. 公告 ----
  if (demoAnnouncementIds.length) {
    await db
      .delete(announcementReads)
      .where(inArray(announcementReads.announcementId, demoAnnouncementIds));
    await db
      .delete(announcementStores)
      .where(inArray(announcementStores.announcementId, demoAnnouncementIds));
    await db.delete(announcements).where(inArray(announcements.id, demoAnnouncementIds));
  }

  // ---- 3. 菜单 ----
  if (demoGoodsIds.length) {
    await db.delete(goodsScopes).where(inArray(goodsScopes.goodsId, demoGoodsIds));
    await db.delete(goods).where(inArray(goods.id, demoGoodsIds));
  }
  await db.delete(categories).where(sql`${categories.code} like 'DEMO\_%'`);

  // ---- 4. 员工 → 门店 → 组织节点（含闭包） ----
  if (demoEmployeeIds.length) {
    await db.delete(employees).where(inArray(employees.id, demoEmployeeIds));
  }
  if (demoStoreIds.length) {
    await db.delete(stores).where(inArray(stores.id, demoStoreIds));
  }
  if (demoUnitIds.length) {
    await db.delete(orgClosure).where(inArray(orgClosure.ancestorId, demoUnitIds));
    await db.delete(orgClosure).where(inArray(orgClosure.descendantId, demoUnitIds));
    await db.delete(orgUnits).where(inArray(orgUnits.id, demoUnitIds));
  }
}

/** 写一条组织节点 + 闭包（与 store.repo.insertClosureForNewNode 同口径） */
async function createOrgUnit(input: {
  code: string;
  name: string;
  type: "STORE" | "REGION";
  parentId: string | null;
  sortOrder: number;
}): Promise<string> {
  const [row] = await db
    .insert(orgUnits)
    .values({
      code: input.code,
      name: input.name,
      type: input.type,
      parentId: input.parentId,
      sortOrder: input.sortOrder,
    })
    .returning();
  if (!row) throw new Error(`创建组织节点失败：${input.code}`);
  await db.execute(sql`
    insert into org_closure (ancestor_id, descendant_id, depth)
    select ancestor_id, ${row.id}::uuid, depth + 1
    from org_closure where descendant_id = ${input.parentId}::uuid
    union all
    select ${row.id}::uuid, ${row.id}::uuid, 0
  `);
  return row.id;
}

export async function seedDemoData(): Promise<{
  stores: number;
  employees: number;
  goods: number;
  orders: number;
  /** 库存流水条数（采购入库 + 按订单行的销售扣减），成本报表的食材成本来源 */
  movements: number;
  /** 已审核采购单张数（按周备货），成本页「采购入库金额」的来源 */
  purchases: number;
  announcements: number;
  chatMessages: number;
  attendance: number;
  consumerSettings: number;
  /** 期间费用笔数（每月每店 5 类，直接归属门店） */
  expenses: number;
  /** 门店月度目标条数（本月 + 上月，每店 1 条/月） */
  targets: number;
}> {
  if (process.env.NODE_ENV === "production") {
    throw new Error("演示数据禁止写入生产库（NODE_ENV=production）");
  }

  const today = todayString();
  /** 演示订单/库存历史天数（3 个月：覆盖本月 + 上月 + 近 30 天环比所需的前 30 天） */
  const DEMO_DAYS = 90;
  const hq = await seedHq();
  const passwordHash = await hashPassword(DEMO_PASSWORD);

  // ---------- 组织树：总部 → 武汉区域 → 门店 ----------
  const regionId = await createOrgUnit({
    code: DEMO_REGION.code,
    name: DEMO_REGION.name,
    type: "REGION",
    parentId: hq.id,
    sortOrder: 10,
  });

  const seededStores: SeededStore[] = [];
  for (const [index, spec] of DEMO_STORES.entries()) {
    // 长沙店挂在总部下（跨区域），武汉两家挂在区域下，用来演示「按区域取数据范围」
    const parentId = spec.code === "DEMO_ST_CS" ? hq.id : regionId;
    const orgUnitId = await createOrgUnit({
      code: spec.code,
      name: spec.orgName,
      type: "STORE",
      parentId,
      sortOrder: index + 1,
    });
    const [storeRow] = await db
      .insert(stores)
      .values({
        orgUnitId,
        name: spec.name,
        address: spec.address,
        phone: spec.phone,
        businessHours: spec.businessHours,
        latitude: spec.latitude,
        longitude: spec.longitude,
      })
      .returning();
    if (!storeRow) throw new Error(`创建门店失败：${spec.name}`);
    seededStores.push({
      id: storeRow.id,
      orgUnitId,
      name: storeRow.name,
      latitude: spec.latitude,
      longitude: spec.longitude,
      index,
    });
  }

  // ---------- 顾客扫码点单配置（每店不同主题与布局） ----------
  let consumerSettingsCount = 0;
  for (const spec of DEMO_CONSUMER_SETTINGS) {
    const store = seededStores[spec.storeIndex];
    if (!store) continue;
    await db.insert(storeConsumerSettings).values({
      storeId: store.id,
      orderingEnabled: true,
      acceptingOrders: true,
      allowSelfOpen: true,
      announcement: spec.announcement,
      themePreset: spec.themePreset,
      templateKey: spec.templateKey,
      heroTitle: spec.heroTitle,
      accentColor: spec.accentColor,
    });
    consumerSettingsCount += 1;
  }

  // ---------- 员工 ----------
  const seededEmployees: SeededEmployee[] = [];
  for (const spec of DEMO_EMPLOYEES) {
    const store = spec.storeIndex === null ? null : seededStores[spec.storeIndex];
    const [row] = await db
      .insert(employees)
      .values({
        employeeNo: spec.employeeNo,
        name: spec.name,
        phone: spec.phone,
        passwordHash,
        gender: spec.gender,
        roles: [...spec.roles],
        storeId: store?.id ?? null,
        orgUnitId: store?.orgUnitId ?? null,
        hireDate: spec.hireDate,
        monthlySalary: spec.monthlySalary,
        remark: spec.remark ?? null,
        mustChangePassword: false,
        status: "ACTIVE",
      })
      .returning();
    if (!row) throw new Error(`创建员工失败：${spec.name}`);
    seededEmployees.push({
      id: row.id,
      employeeNo: row.employeeNo,
      name: row.name,
      roles: spec.roles as unknown as string[],
      storeIndex: spec.storeIndex,
    });
  }

  // 工号序列推到最大值之后：之后正常建档不会撞号
  await db.execute(
    sql`select setval('employee_no_seq', (select max(employee_no::bigint) from employees))`,
  );

  const employeeByNo = new Map(seededEmployees.map((e) => [e.employeeNo, e]));
  const storeEmployees = (storeIndex: number): SeededEmployee[] =>
    seededEmployees.filter((e) => e.storeIndex === storeIndex);

  // ---------- 期间费用（直接归属门店，按月入账）+ 门店月度目标 ----------
  // 口径：房租/水电/折旧/平台抽佣/营销每月一笔，挂在当月 1 日；只录本月与上月（够看环比与当月净利）。
  // 金额按「租金约占营收 10%~12%、期间费用合计约 18%~20%」配，让演示的净利率落在餐饮合理区间。
  const financeOperator = seededEmployees.find((e) => e.roles.includes("FINANCE"));
  const monthStartOf = (dateStr: string): string => `${dateStr.slice(0, 7)}-01`;
  const prevMonthStart = (() => {
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() - 1);
    return d.toISOString().slice(0, 10);
  })();
  const demoMonths = [prevMonthStart, monthStartOf(today)];
  const DEMO_MONTHLY_EXPENSES: Array<{ storeIndex: number; amount: Record<string, number> }> = [
    // 光谷：6 人、营收最高 → 租金/佣金也最高
    { storeIndex: 0, amount: { RENT: 28000, UTILITIES: 6000, DEPRECIATION: 5000, PLATFORM_COMMISSION: 7000, MARKETING: 2500 } },
    { storeIndex: 1, amount: { RENT: 24000, UTILITIES: 5000, DEPRECIATION: 4500, PLATFORM_COMMISSION: 6500, MARKETING: 2200 } },
    { storeIndex: 2, amount: { RENT: 20000, UTILITIES: 4500, DEPRECIATION: 4000, PLATFORM_COMMISSION: 6000, MARKETING: 2000 } },
  ];
  const expenseRows: Array<typeof expenses.$inferInsert> = [];
  for (const incurredOn of demoMonths) {
    for (const plan of DEMO_MONTHLY_EXPENSES) {
      const store = seededStores[plan.storeIndex];
      if (!store) continue;
      for (const [category, amount] of Object.entries(plan.amount)) {
        expenseRows.push({
          storeId: store.id,
          category,
          amount: amount.toFixed(2),
          incurredOn,
          note: `${incurredOn.slice(0, 7)} 月${category === "RENT" ? "房租" : category === "UTILITIES" ? "水电燃气" : category === "DEPRECIATION" ? "折旧" : category === "PLATFORM_COMMISSION" ? "平台抽佣" : "营销推广"}`,
          createdBy: financeOperator?.id ?? null,
          createdByName: financeOperator?.name ?? "总部财务",
        });
      }
    }
  }
  if (expenseRows.length) await db.insert(expenses).values(expenseRows);

  // 月度目标：本月按略高于实际的水平设（让达成率接近时间进度、部分店略落后），上月同口径
  const DEMO_TARGETS = [
    // 光谷 6 人、人工率偏高 → 人工率目标 20% 会「超标」，演示异常提示
    { storeIndex: 0, revenueTarget: 250000, foodCostRateTarget: 36, laborRateTarget: 20, netProfitTarget: 30000 },
    { storeIndex: 1, revenueTarget: 250000, foodCostRateTarget: 38, laborRateTarget: 19, netProfitTarget: 55000 },
    { storeIndex: 2, revenueTarget: 240000, foodCostRateTarget: 37, laborRateTarget: 19, netProfitTarget: 55000 },
  ];
  const targetRows: Array<typeof storeTargets.$inferInsert> = [];
  for (const incurredOn of demoMonths) {
    for (const spec of DEMO_TARGETS) {
      const store = seededStores[spec.storeIndex];
      if (!store) continue;
      targetRows.push({
        storeId: store.id,
        periodMonth: incurredOn.slice(0, 7),
        revenueTarget: spec.revenueTarget.toFixed(2),
        foodCostRateTarget: spec.foodCostRateTarget.toFixed(2),
        laborRateTarget: spec.laborRateTarget.toFixed(2),
        netProfitTarget: spec.netProfitTarget.toFixed(2),
        updatedBy: financeOperator?.id ?? null,
        updatedByName: financeOperator?.name ?? "总部财务",
      });
    }
  }
  if (targetRows.length) await db.insert(storeTargets).values(targetRows);

  // ---------- 分类与商品 ----------
  const categoryIds = new Map<string, string>();
  for (const spec of DEMO_CATEGORIES) {
    const [row] = await db
      .insert(categories)
      .values({ code: spec.code, name: spec.name, sortOrder: spec.sortOrder })
      .returning();
    if (!row) throw new Error(`创建分类失败：${spec.name}`);
    categoryIds.set(spec.code, row.id);
  }

  const seededGoods: Array<{
    id: string;
    name: string;
    price: string;
    unit: string;
    pricingType: string;
  }> = [];
  for (const spec of DEMO_GOODS) {
    const guide = Number(spec.guidePrice);
    const [row] = await db
      .insert(goods)
      .values({
        code: spec.code,
        name: spec.name,
        categoryId: categoryIds.get(spec.categoryCode) ?? null,
        description: spec.description,
        pricingType: spec.pricingType,
        unit: spec.unit,
        guidePrice: guide.toFixed(2),
        // 门店可改价区间：指导价 −10% ~ +20%，让「店长改价」有合法空间
        minPrice: (guide * 0.9).toFixed(2),
        maxPrice: (guide * 1.2).toFixed(2),
      })
      .returning();
    if (!row) throw new Error(`创建商品失败：${spec.name}`);
    seededGoods.push({
      id: row.id,
      name: row.name,
      price: guide.toFixed(2),
      unit: spec.unit,
      pricingType: spec.pricingType,
    });
  }

  // ---------- 门店商品 + 桌台 ----------
  for (const store of seededStores) {
    // 长沙店不放称重小龙虾，模拟「按门店差异化上架」
    const goodsForStore =
      store.index === 2 ? seededGoods.filter((g) => g.name !== "蒜蓉小龙虾") : seededGoods;
    await db.insert(storeGoods).values(
      goodsForStore.map((g) => ({
        storeId: store.id,
        goodsId: g.id,
        // 不同门店价格略有差异（都在可改价区间内）
        price: (Number(g.price) * (1 + store.index * 0.02)).toFixed(2),
        status: "ON_SALE",
      })),
    );
    await db.insert(diningTables).values(
      DEMO_TABLES.map((t, i) => ({
        storeId: store.id,
        name: t.name,
        zone: t.zone,
        capacity: t.capacity,
        sortOrder: i,
      })),
    );
  }

  // ---------- 排班（昨天 ~ 未来 5 天）+ 考勤（过去 3 天） ----------
  const scheduleDays = [-1, 0, 1, 2, 3, 4, 5];
  const attendanceDays = [-3, -2, -1];
  let attendanceCount = 0;

  for (const store of seededStores) {
    const members = storeEmployees(store.index);
    for (const member of members) {
      for (const dayOffset of scheduleDays) {
        const workDate = shiftDate(today, dayOffset);
        // 店长/厨师长固定全天；服务员轮休，制造「有人休息」的真实排班
        const isServiceCrew = member.roles.includes(ROLE_CODES.STAFF);
        const restDay = isServiceCrew && (workDate.charCodeAt(9) + dayOffset) % 4 === 0;
        const shiftCode = restDay ? "REST_FULL" : "FULL";
        await db.insert(employeeSchedules).values({
          storeId: store.id,
          employeeId: member.id,
          workDate,
          shiftCode,
          startTime: restDay ? null : "09:30",
          endTime: restDay ? null : "21:30",
          note: restDay ? "轮休" : null,
          createdBy: employeeByNo.get("10000000004")?.id ?? null,
          updatedBy: employeeByNo.get("10000000004")?.id ?? null,
          updatedByName: "王强",
        });
      }

      for (const dayOffset of attendanceDays) {
        const workDate = shiftDate(today, dayOffset);
        const restDay =
          member.roles.includes(ROLE_CODES.STAFF) && (workDate.charCodeAt(9) + dayOffset) % 4 === 0;
        // 用「员工序号 + 日期」决定异常类型，保证每次重跑结果一致（可复现）
        const fingerprint = (Number(member.employeeNo.slice(-2)) + Math.abs(dayOffset)) % 7;
        const status = restDay
          ? "REST_DAY"
          : fingerprint === 0
            ? "LATE"
            : fingerprint === 1
              ? "LATE_EARLY_LEAVE"
              : fingerprint === 2
                ? "MISSING"
                : "NORMAL";

        const lateMinutes =
          status === "LATE" || status === "LATE_EARLY_LEAVE" ? 8 + (fingerprint % 5) * 3 : 0;
        const earlyLeaveMinutes = status === "LATE_EARLY_LEAVE" ? 25 : 0;
        const hasClockIn = status !== "MISSING" && status !== "REST_DAY";
        const hasClockOut = status === "NORMAL" || status === "LATE";

        await db.insert(attendanceRecords).values({
          storeId: store.id,
          employeeId: member.id,
          workDate,
          scheduleShiftCode: restDay ? "REST_FULL" : "FULL",
          scheduleStartTime: restDay ? null : "09:30",
          scheduleEndTime: restDay ? null : "21:30",
          clockInAt: hasClockIn
            ? at(workDate, `09:${String(30 + lateMinutes).padStart(2, "0")}`)
            : null,
          clockInLatitude: hasClockIn ? jitterCoordinate(store.latitude, 60) : null,
          clockInLongitude: hasClockIn ? jitterCoordinate(store.longitude, 60) : null,
          clockInDistance: hasClockIn ? 20 + (fingerprint % 6) * 9 : null,
          clockInAccuracy: hasClockIn ? 12 + (fingerprint % 4) * 5 : null,
          clockInSource: "APP",
          clockOutAt: hasClockOut
            ? at(workDate, `21:${String(30 - earlyLeaveMinutes).padStart(2, "0")}`)
            : null,
          clockOutLatitude: hasClockOut ? jitterCoordinate(store.latitude, 60) : null,
          clockOutLongitude: hasClockOut ? jitterCoordinate(store.longitude, 60) : null,
          clockOutDistance: hasClockOut ? 25 + (fingerprint % 5) * 8 : null,
          clockOutAccuracy: hasClockOut ? 15 : null,
          clockOutSource: hasClockOut ? "APP" : null,
          status,
          lateMinutes,
          earlyLeaveMinutes,
          note: status === "MISSING" ? "未见打卡记录，待店长补卡" : null,
        });
        attendanceCount += 1;
      }
    }
  }

  // ---------- 公告（全部门店 / 指定门店 / 已撤回 / 未来生效） ----------
  let announcementCount = 0;
  for (const spec of DEMO_ANNOUNCEMENTS) {
    const publisher =
      spec.publisherEmployeeNo === "10000000001"
        ? (
            await db
              .select({ id: employees.id, name: employees.name, roles: employees.roles })
              .from(employees)
              .where(eq(employees.employeeNo, "10000000001"))
              .limit(1)
          )[0]
        : employeeByNo.get(spec.publisherEmployeeNo);
    if (!publisher)
      throw new Error(`公告发布人不存在：${spec.publisherEmployeeNo}（先跑 db:seed 建超管）`);

    const publisherRoles = (publisher.roles ?? []) as string[];
    const isHqPublisher =
      publisherRoles.includes(ROLE_CODES.SUPER_ADMIN) ||
      publisherRoles.includes(ROLE_CODES.FINANCE);
    const scopeType = spec.storeIndexes === null ? "ALL" : "STORES";
    const targetStores =
      spec.storeIndexes === null ? [] : spec.storeIndexes.map((i) => seededStores[i]!);

    // 门店署名取「发布人所在门店」，发布人没有门店时退回公告目标门店
    const publisherStoreIndex = employeeByNo.get(spec.publisherEmployeeNo)?.storeIndex ?? null;
    const publisherStoreName =
      (publisherStoreIndex !== null ? seededStores[publisherStoreIndex]?.name : undefined) ??
      targetStores[0]?.name ??
      "门店";

    const startAt = at(shiftDate(today, spec.startOffsetDays), "09:00");
    const endAt = at(shiftDate(today, spec.endOffsetDays), "23:59");
    const [row] = await db
      .insert(announcements)
      .values({
        storeId: scopeType === "STORES" && targetStores.length === 1 ? targetStores[0]!.id : null,
        scopeType,
        title: spec.title,
        body: spec.body,
        startAt,
        endAt,
        revokedAt: spec.revoked ? at(shiftDate(today, spec.startOffsetDays + 1), "10:30") : null,
        revokedBy: spec.revoked ? publisher.id : null,
        revokedByName: spec.revoked ? publisher.name : "",
        createdBy: publisher.id,
        createdByName: publisher.name,
        createdByTitle: isHqPublisher
          ? `总部 · ${publisherRoles.includes(ROLE_CODES.SUPER_ADMIN) ? "超级管理员" : "财务"}`
          : `${publisherStoreName} · ${roleLabel(publisherRoles)}`,
        createdAt: at(shiftDate(today, spec.startOffsetDays), "09:00"),
      })
      .returning();
    if (!row) throw new Error(`创建公告失败：${spec.title}`);
    announcementCount += 1;

    if (targetStores.length > 0) {
      await db
        .insert(announcementStores)
        .values(targetStores.map((s) => ({ announcementId: row.id, storeId: s!.id })));
    }
    // 已读回执：只给一部分员工，制造「未读红点」的走查素材
    const readers = seededEmployees.filter((_, i) => i % 3 === 0).slice(0, 4);
    if (readers.length > 0 && !spec.revoked) {
      await db.insert(announcementReads).values(
        readers.map((r) => ({
          announcementId: row.id,
          employeeId: r.id,
          readAt: at(shiftDate(today, spec.startOffsetDays), "12:00"),
        })),
      );
    }
  }

  // ---------- 门店群聊 ----------
  let chatCount = 0;
  for (const spec of DEMO_CHAT) {
    const store = seededStores[spec.storeIndex];
    if (!store) continue;
    const sender = employeeByNo.get(spec.employeeNo);
    if (!sender) continue;
    await db.insert(storeChatMessages).values({
      storeId: store.id,
      senderId: sender.id,
      senderName: sender.name,
      senderRoles: [...sender.roles],
      content: spec.content,
      clientMsgId: `demo-${spec.storeIndex}-${chatCount}`,
      createdAt: at(shiftDate(today, spec.dayOffset), spec.time),
    });
    chatCount += 1;
  }

  // ---------- 历史订单（近 30 天，给销售 / 成本 / 资金报表与收银台账用） ----------
  // 每天 45~70 单（周末上浮 + 门店与日期抖动），30 天覆盖报表默认窗口，
  // 这样「人工成本率 / 食材成本率」才有可解释的分母，而不是 1 天营业对 1 个月工资。
  let orderCount = 0;
  let movementCount = 0;
  let purchaseCount = 0;
  const paymentMethods = ["WECHAT", "ALIPAY", "CASH", "CARD"];
  /**
   * 演示用食材成本率：中餐食材成本通常占售价 35%~40%，这里按 38% 反推单位成本写进库存流水，
   * 让成本页的「食材成本率」落在可解释区间；真实成本由采购价与 BOM 决定，不使用本估算。
   */
  const DEMO_FOOD_COST_RATIO = 0.38;
  const unitCostOf = (price: string) => (Number(price) * DEMO_FOOD_COST_RATIO).toFixed(2);

  for (const store of seededStores) {
    const staff = storeEmployees(store.index);
    const allStoreGoods = await db
      .select({ id: storeGoods.id, goodsId: storeGoods.goodsId, price: storeGoods.price })
      .from(storeGoods)
      .where(eq(storeGoods.storeId, store.id));
    const soldQty = new Map<string, number>();
    /** 每日销量（dayOffset → goodsId → 数量）：按周采购要按「下一周要卖多少」来进货 */
    const demandByDay = new Map<number, Map<string, number>>();

    // 90 天历史：成本页「近 30 天 vs 前 30 天」、经营总览「上月 vs 本月」都要有可比基数，
    // 只造 30 天会让环比出现 +500% 这类没有意义的对比。
    for (let dayOffset = -(DEMO_DAYS - 1); dayOffset <= 0; dayOffset += 1) {
      const workDate = shiftDate(today, dayOffset);
      const weekday = new Date(`${workDate}T00:00:00.000Z`).getUTCDay();
      const isWeekend = weekday === 0 || weekday === 5 || weekday === 6;
      const ordersToday = 45 + (isWeekend ? 17 : 0) + ((store.index * 5 + Math.abs(dayOffset) * 3) % 7);
      const dayOrders: Array<typeof orders.$inferInsert> = [];
      const dayItems: Array<typeof orderItems.$inferInsert> = [];
      const dayMovements: Array<typeof inventoryMovements.$inferInsert> = [];

      for (let i = 0; i < ordersToday; i += 1) {
        // 午市 11:00-14:00 / 晚市 17:00-21:00 两个高峰，避免一天的单挤在同一时刻
        const slot = i % 2 === 0 ? 11 + (i % 4) : 17 + (i % 5);
        const createdTime = `${String(slot).padStart(2, "0")}:${String((i * 17) % 60).padStart(2, "0")}`;
        const createdAt = at(workDate, createdTime);
        const isCancelled = (i + Math.abs(dayOffset)) % 23 === 0;
        const isTakeout = i % 5 === 4;
        const lineCount = 1 + (i % 3);
        const chosen = Array.from({ length: lineCount }, (_, k) => {
          return allStoreGoods[(i * 3 + k * 2 + store.index) % allStoreGoods.length]!;
        });

        const orderId = randomUUID();
        const itemRows = chosen.map((g, k) => {
          const goodsMeta = seededGoods.find((sg) => sg.id === g.goodsId);
          const quantity = 1 + ((i + k) % 3);
          const unitPrice = Number(g.price);
          const lineAmount = unitPrice * quantity;
          return {
            orderId,
            lineNo: k + 1,
            storeGoodsId: g.id,
            goodsId: g.goodsId,
            goodsName: goodsMeta?.name ?? "演示菜品",
            unitPrice: unitPrice.toFixed(2),
            pricingType: goodsMeta?.pricingType ?? "FIXED",
            unit: goodsMeta?.unit ?? "份",
            quantity,
            lineAmount: lineAmount.toFixed(2),
          };
        });
        const totalAmount = itemRows.reduce((sum, r) => sum + Number(r.lineAmount), 0).toFixed(2);
        const cashier = staff[(i + store.index) % staff.length]!;
        const paidAt = isCancelled ? null : new Date(createdAt.getTime() + 45 * 60 * 1000);

        dayOrders.push({
          id: orderId,
          orderNo: `DEMO${store.index + 1}${workDate.replaceAll("-", "").slice(2)}${String(i + 1).padStart(3, "0")}`,
          storeId: store.id,
          status: isCancelled ? "CANCELLED" : "COMPLETED",
          dineType: isTakeout ? "TAKEOUT" : "DINE_IN",
          tableNo: isTakeout ? null : (DEMO_TABLES[i % DEMO_TABLES.length]?.name ?? null),
          totalAmount,
          createdBy: cashier.id,
          source: "STAFF",
          remark: isTakeout ? "外带" : null,
          createdAt,
          paidAt,
          paymentMethod: isCancelled
            ? null
            : paymentMethods[(i + store.index) % paymentMethods.length],
          paidBy: isCancelled ? null : cashier.id,
          paidByName: isCancelled ? null : cashier.name,
          receivedAmount: isCancelled ? null : totalAmount,
          changeAmount: isCancelled ? null : "0.00",
          preparingAt: isCancelled ? null : new Date(createdAt.getTime() + 3 * 60 * 1000),
          completedAt: isCancelled ? null : new Date(createdAt.getTime() + 50 * 60 * 1000),
          cancelledAt: isCancelled ? new Date(createdAt.getTime() + 10 * 60 * 1000) : null,
          cancelReason: isCancelled ? "客人临时取消" : null,
        });
        dayItems.push(...itemRows);

        if (!isCancelled) {
          for (const row of itemRows) {
            const goodsMeta = seededGoods.find((sg) => sg.id === row.goodsId);
            const avgCost = unitCostOf(goodsMeta?.price ?? row.unitPrice);
            dayMovements.push({
              storeId: store.id,
              goodsId: row.goodsId,
              type: "SALE",
              qtyDelta: (-Number(row.quantity)).toFixed(3),
              avgCostAfter: avgCost,
              refType: "ORDER",
              refId: orderId,
              operatorId: cashier.id,
              operatorName: cashier.name,
              // source 受 0044 约束（web/desktop-workbench/mobile-app/system/unknown）；
              // 演示脚本代替店内端自动扣减，按「系统自动扣减」记
              source: "system",
              createdAt: new Date(createdAt.getTime() + 45 * 60 * 1000),
            });
            soldQty.set(row.goodsId, (soldQty.get(row.goodsId) ?? 0) + Number(row.quantity));
            const dayDemand = demandByDay.get(dayOffset) ?? new Map<string, number>();
            dayDemand.set(row.goodsId, (dayDemand.get(row.goodsId) ?? 0) + Number(row.quantity));
            demandByDay.set(dayOffset, dayDemand);
          }
        }
      }

      // 整天一次批量写入：5000 单的演示库靠逐条 await 会慢到不可用
      if (dayOrders.length) await db.insert(orders).values(dayOrders);
      if (dayItems.length) await db.insert(orderItems).values(dayItems);
      if (dayMovements.length) {
        await db.insert(inventoryMovements).values(dayMovements);
        movementCount += dayMovements.length;
      }
      orderCount += dayOrders.length;
    }

    // 备货：按周采购入库（餐饮常见节奏），批次日 08:30 到货，覆盖到下次到货前一天
    // 采购单是 APPROVED 状态、带明细，成本页的「采购入库金额」与「期初/期末库存」才对得上；
    // 单价按售价 38% 反推的固定成本，移动平均因此恒等于该单价，恒等式只受分位舍入影响。
    const purchasers = staff[0]!;
    // 供应商主数据 + 应付：演示库把采购单挂到主数据上，并生成对应应付（老批次已付清、近批次留欠款）
    const demoSupNames = ["演示供应商", "生鲜直供（演示）", "粮油副食（演示）"];
    const supplierIdByName = new Map<string, string>();
    for (const name of demoSupNames) {
      const [row] = await db
        .insert(suppliers)
        .values({
          name,
          contactName: name.includes("生鲜") ? "李经理" : name.includes("粮油") ? "赵经理" : "王经理",
          phone: "027-8888" + String(1000 + demoSupNames.indexOf(name)),
          note: "演示数据",
          createdByName: "演示数据",
        })
        .onConflictDoNothing({ target: suppliers.name })
        .returning();
      if (row) supplierIdByName.set(name, row.id);
    }
    // onConflictDoNothing 命中时拿不到 returning，补查一次
    for (const name of demoSupNames) {
      if (supplierIdByName.has(name)) continue;
      const [row] = await db.select({ id: suppliers.id }).from(suppliers).where(eq(suppliers.name, name)).limit(1);
      if (row) supplierIdByName.set(name, row.id);
    }
    // 按周到货铺满整段历史（首个批次日早于第一笔订单，第二至末批各覆盖一周），最后一批覆盖到 today。
    // 进货量 = 本周销量 × 1.03（最后一批 1.1，留出安全库存给盘点/期末账面演示），库存不会逐周累积成周转十几天的假象。
    const purchaseDays: number[] = [];
    for (let d = -DEMO_DAYS; d <= -6; d += 7) purchaseDays.push(d);
    purchaseDays.push(-2);
    const inventoryRows: Array<typeof inventories.$inferInsert> = [];
    const purchasedTotalByGoods = new Map<string, number>();
    for (let b = 0; b < purchaseDays.length; b += 1) {
      const batchDay = purchaseDays[b]!;
      const nextDay = purchaseDays[b + 1] ?? 1; // 最后一批覆盖到 today（offset 0）
      const batchDate = shiftDate(today, batchDay);
      const batchAt = at(batchDate, "08:30");
      const itemRows: Array<{ goodsId: string; goodsName: string; unit: string; qty: number; unitCost: string; amount: string }> = [];
      for (const g of allStoreGoods) {
        let need = 0;
        for (let d = batchDay; d < nextDay; d += 1) need += demandByDay.get(d)?.get(g.goodsId) ?? 0;
        if (need <= 0) continue;
        // 按周进货量 = 本周销量 × 1.03（最后一批 1.1，留 10% 安全库存，期末账面自然留一点够盘点演示）
        const isLastBatch = b === purchaseDays.length - 1;
        const qty = Math.ceil(need * (isLastBatch ? 1.1 : 1.03));
        const goodsMeta = seededGoods.find((sg) => sg.id === g.goodsId);
        const unitCost = unitCostOf(goodsMeta?.price ?? g.price);
        itemRows.push({
          goodsId: g.goodsId,
          goodsName: goodsMeta?.name ?? "演示菜品",
          unit: goodsMeta?.unit ?? "份",
          qty,
          unitCost,
          amount: (Number(unitCost) * qty).toFixed(2),
        });
        purchasedTotalByGoods.set(g.goodsId, (purchasedTotalByGoods.get(g.goodsId) ?? 0) + qty);
      }
      if (itemRows.length === 0) continue;
      const totalAmount = itemRows.reduce((sum, r) => sum + Number(r.amount), 0).toFixed(2);
      const supplierName = demoSupNames[(store.index + b) % demoSupNames.length]!;
      const supplierId = supplierIdByName.get(supplierName) ?? null;
      const [po] = await db
        .insert(purchaseOrders)
        .values({
          orderNo: `PO-${batchDate.replaceAll("-", "")}-DEMO${store.index + 1}${b + 1}`,
          storeId: store.id,
          supplierName,
          supplierId,
          status: "APPROVED",
          totalAmount,
          note: "演示数据：按周备货",
          operatorId: purchasers.id,
          operatorName: purchasers.name,
          approvedBy: purchasers.id,
          approvedByName: purchasers.name,
          approvedAt: batchAt,
          source: "system",
          approvedSource: "system",
          createdAt: batchAt,
          updatedAt: batchAt,
        })
        .returning();
      if (!po) throw new Error("创建演示采购单失败");
      await db.insert(purchaseOrderItems).values(
        itemRows.map((r) => ({
          purchaseOrderId: po.id,
          goodsId: r.goodsId,
          goodsName: r.goodsName,
          unit: r.unit,
          quantity: r.qty.toFixed(3),
          unitCost: r.unitCost,
          amount: r.amount,
          createdAt: batchAt,
        })),
      );
      // 应付：每张审核入库的采购单一条；10 天前的批次视为已付清，近批次留未付/部分付款
      const payableDay = shiftDate(today, batchDay);
      const daysAgo = Math.abs(batchDay);
      const payableStatus = daysAgo >= 10 ? "PAID" : daysAgo >= 6 ? "PARTIAL" : "UNPAID";
      const [payable] = await db
        .insert(payables)
        .values({
          storeId: store.id,
          supplierId,
          supplierName,
          purchaseOrderId: po.id,
          purchaseOrderNo: po.orderNo,
          amount: totalAmount,
          bizDate: payableDay,
          status: payableStatus,
          note: "演示数据：采购入库自动生成",
          createdAt: batchAt,
          updatedAt: batchAt,
        })
        .returning();
      if (payable && payableStatus !== "UNPAID") {
        const payDate = shiftDate(today, batchDay + 2);
        const payAmount =
          payableStatus === "PAID" ? totalAmount : (Number(totalAmount) * 0.5).toFixed(2);
        await db.insert(payablePayments).values({
          payableId: payable.id,
          amount: payAmount,
          paidOn: payDate,
          method: "BANK",
          note: payableStatus === "PAID" ? "演示数据：月结付款" : "演示数据：先付一半",
          operatorName: "演示数据",
          createdAt: at(payDate, "15:00"),
        });
      }

      const poMovements: Array<typeof inventoryMovements.$inferInsert> = itemRows.map((r) => ({
        storeId: store.id,
        goodsId: r.goodsId,
        type: "PURCHASE",
        qtyDelta: r.qty.toFixed(3),
        avgCostAfter: r.unitCost,
        refType: "PURCHASE_ORDER",
        refId: po.id,
        operatorId: purchasers.id,
        operatorName: purchasers.name,
        source: "system",
        createdAt: batchAt,
      }));
      await db.insert(inventoryMovements).values(poMovements);
      movementCount += poMovements.length;
      purchaseCount += 1;
    }

    // 期末账面 = 累计采购 − 累计销售（与流水同源，跑完 seed 后库存台账、盘点录入都从这里取）
    for (const g of allStoreGoods) {
      const purchased = purchasedTotalByGoods.get(g.goodsId) ?? 0;
      if (purchased <= 0) continue;
      const sold = soldQty.get(g.goodsId) ?? 0;
      const goodsMeta = seededGoods.find((sg) => sg.id === g.goodsId);
      inventoryRows.push({
        storeId: store.id,
        goodsId: g.goodsId,
        quantity: Math.max(0, purchased - sold).toFixed(3),
        avgCost: unitCostOf(goodsMeta?.price ?? g.price),
        updatedAt: new Date(),
      });
    }
    if (inventoryRows.length) {
      await db.insert(inventories).values(inventoryRows);
    }
  }

  return {
    stores: seededStores.length,
    employees: seededEmployees.length,
    goods: seededGoods.length,
    orders: orderCount,
    movements: movementCount,
    purchases: purchaseCount,
    announcements: announcementCount,
    chatMessages: chatCount,
    attendance: attendanceCount,
    consumerSettings: consumerSettingsCount,
    expenses: expenseRows.length,
    targets: targetRows.length,
  };
}

const isMain = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url
  : false;

if (isMain) {
  try {
    console.warn("[demo] 清理上一批演示数据 …");
    await resetDemoData();
    console.warn("[demo] 生成演示数据 …");
    const result = await seedDemoData();
    console.warn(
      `[demo] 完成：门店 ${result.stores} 家、员工 ${result.employees} 人、商品 ${result.goods} 个、` +
        `订单 ${result.orders} 单、采购单 ${result.purchases} 张、库存流水 ${result.movements} 条、期间费用 ${result.expenses} 笔、目标 ${result.targets} 条、排班考勤 ${result.attendance} 条、公告 ${result.announcements} 条、群消息 ${result.chatMessages} 条、` +
        `顾客点单配置 ${result.consumerSettings} 家（均启用扫码点单）`,
    );
    console.warn(`[demo] 登录工号 10000000002~10000000015，密码统一 ${DEMO_PASSWORD}`);
  } catch (err) {
    console.error(err);
    process.exitCode = 1;
  } finally {
    await pool.end();
    // 与 seed.ts 同理：Redis 等长连接会让事件循环不退出
    process.exit(process.exitCode ?? 0);
  }
}
