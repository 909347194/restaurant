/**
 * 集成测试：采购入库 + 库存台账。
 * 覆盖：草稿不影响库存、审核入库写流水与加权成本、二次入库重算均价、
 *       重复审核拒绝、越店拒绝、未登录 401、台账/流水范围过滤。
 * 跑在真实 PostgreSQL 测试库（restaurant_test）上。
 */
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { ERROR_CODES, ROLE_CODES } from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
let superToken = "";
let storeAId = "";
let storeBId = "";
let goods1Id = "";
let goods2Id = "";

interface LoggedIn { token: string; employeeNo: string }
async function login(
  employeeNo: string,
  password: string,
  client?: "web" | "desktop-cashier" | "mobile-app",
): Promise<LoggedIn> {
  const res = await request(app)
    .post("/api/v1/auth/login")
    .send({ employeeNo, password, ...(client ? { client } : {}) });
  expect(res.status).toBe(200);
  return { token: res.body.data.accessToken as string, employeeNo };
}
function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

/** 建一个已改密、属于指定门店的活跃员工，返回其令牌（client 缺省为网页端登录）。 */
async function activeEmployee(
  name: string,
  roles: string[],
  storeId: string | null,
  password: string,
  client?: "web" | "desktop-cashier",
): Promise<string> {
  const phone = `139${String(Date.now()).slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;
  const created = await request(app).post("/api/v1/employees").set(auth(superToken)).send({
    name, phone, roles, ...(storeId ? { storeId } : {}),
    hireDate: "2026-01-01", monthlySalary: 8000, initialPassword: "Init@123456",
  });
  expect(created.status).toBe(201);
  const employeeNo = created.body.data.employeeNo as string;
  const first = await login(employeeNo, "Init@123456");
  const changed = await request(app).post("/api/v1/auth/change-password").set(auth(first.token)).send({
    oldPassword: "Init@123456", newPassword: password,
  });
  expect(changed.status).toBe(200);
  return (await login(employeeNo, password, client)).token;
}

beforeAll(async () => {
  await pool.query(
    `TRUNCATE TABLE inventory_count_items, inventory_counts, inventory_movements, inventories, purchase_order_items, purchase_orders,
       order_items, orders, store_goods, goods_scope, goods, categories, stores, org_closure,
       org_units, refresh_tokens, employees RESTART IDENTITY CASCADE`,
  );
  const hq = await seedHq();
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [seeded.employeeNo]);
  superToken = (await login(seeded.employeeNo, SUPER_PASSWORD)).token;

  for (const [code, name] of [["STK_A", "库存测试A店"], ["STK_B", "库存测试B店"]]) {
    const unit = await request(app).post("/api/v1/store/org-units").set(auth(superToken))
      .send({ code, name, type: "STORE", parentId: hq.id });
    expect(unit.status).toBe(201);
    const store = await request(app).post("/api/v1/store/stores").set(auth(superToken))
      .send({ orgUnitId: unit.body.data.id });
    expect(store.status).toBe(201);
    if (code === "STK_A") storeAId = store.body.data.id; else storeBId = store.body.data.id;
  }

  for (const [code, name] of [["STK_G1", "土豆"], ["STK_G2", "牛肉"]]) {
    const goods = await request(app).post("/api/v1/store/goods").set(auth(superToken)).send({
      code, name, pricingType: "FIXED", unit: "斤",
      guidePrice: 10, minPrice: 5, maxPrice: 20,
    });
    expect(goods.status).toBe(201);
    if (code === "STK_G1") goods1Id = goods.body.data.id; else goods2Id = goods.body.data.id;
  }
});

describe("采购入库 + 库存台账", () => {
  it("草稿单不影响库存；审核后写库存流水并计算加权成本", async () => {
    const created = await request(app).post("/api/v1/stock/purchases").set(auth(superToken)).send({
      storeId: storeAId,
      supplierName: "供应商甲",
      items: [
        { goodsId: goods1Id, quantity: 10, unitCost: 4 },
        { goodsId: goods2Id, quantity: 5, unitCost: 30 },
      ],
    });
    expect(created.status).toBe(201);
    const orderId = created.body.data.id as string;
    expect(created.body.data.status).toBe("DRAFT");
    expect(created.body.data.totalAmount).toBe(190);
    expect(created.body.data.items).toHaveLength(2);

    // 草稿阶段库存为空
    const before = await request(app).get(`/api/v1/stock/inventories?storeId=${storeAId}`).set(auth(superToken));
    expect(before.status).toBe(200);
    expect(before.body.data.list).toHaveLength(0);

    const approved = await request(app).post(`/api/v1/stock/purchases/${orderId}/approve`).set(auth(superToken));
    expect(approved.status).toBe(200);
    expect(approved.body.data.status).toBe("APPROVED");
    expect(approved.body.data.approvedByName).toBeTruthy();

    const after = await request(app).get(`/api/v1/stock/inventories?storeId=${storeAId}`).set(auth(superToken));
    expect(after.body.data.list).toHaveLength(2);
    const potato = after.body.data.list.find((r: { goodsId: string }) => r.goodsId === goods1Id);
    expect(potato.quantity).toBe(10);
    expect(potato.avgCost).toBe(4);
    expect(potato.amount).toBe(40);

    const movements = await request(app)
      .get(`/api/v1/stock/inventory-movements?storeId=${storeAId}&goodsId=${goods1Id}`)
      .set(auth(superToken));
    expect(movements.status).toBe(200);
    expect(movements.body.data.list).toHaveLength(1);
    expect(movements.body.data.list[0].type).toBe("PURCHASE");
    expect(movements.body.data.list[0].refId).toBe(orderId);
  });

  it("二次入库按移动加权平均重算成本，且重复审核被拒绝", async () => {
    const created = await request(app).post("/api/v1/stock/purchases").set(auth(superToken)).send({
      storeId: storeAId,
      items: [{ goodsId: goods1Id, quantity: 10, unitCost: 6 }],
    });
    expect(created.status).toBe(201);
    const orderId = created.body.data.id as string;

    const approved = await request(app).post(`/api/v1/stock/purchases/${orderId}/approve`).set(auth(superToken));
    expect(approved.status).toBe(200);

    // 原 10 斤 @4 + 新 10 斤 @6 → 20 斤 @5
    const after = await request(app).get(`/api/v1/stock/inventories?storeId=${storeAId}`).set(auth(superToken));
    const potato = after.body.data.list.find((r: { goodsId: string }) => r.goodsId === goods1Id);
    expect(potato.quantity).toBe(20);
    expect(potato.avgCost).toBe(5);

    const again = await request(app).post(`/api/v1/stock/purchases/${orderId}/approve`).set(auth(superToken));
    expect(again.status).toBe(409);
    expect(again.body.code).toBe(ERROR_CODES.CONFLICT);
  });

  it("越店采购被拒；店长只能看本店；未登录 401", async () => {
    const managerToken = await activeEmployee("库存店长", [ROLE_CODES.STORE_MANAGER], storeBId, "Mgr@123456");

    // 店长给 A 店建采购 → 越店 403
    const cross = await request(app).post("/api/v1/stock/purchases").set(auth(managerToken)).send({
      storeId: storeAId,
      items: [{ goodsId: goods1Id, quantity: 1, unitCost: 1 }],
    });
    expect(cross.status).toBe(403);

    // 店长看台账只有本店 B（B 店尚无库存 → 空）
    const ledger = await request(app).get("/api/v1/stock/inventories").set(auth(managerToken));
    expect(ledger.status).toBe(200);
    expect(ledger.body.data.list.every((r: { storeId: string }) => r.storeId === storeBId)).toBe(true);

    // 店长给 B 店建单 → 成功
    const own = await request(app).post("/api/v1/stock/purchases").set(auth(managerToken)).send({
      storeId: storeBId,
      items: [{ goodsId: goods1Id, quantity: 3, unitCost: 2 }],
    });
    expect(own.status).toBe(201);

    const unauth = await request(app).get("/api/v1/stock/inventories");
    expect(unauth.status).toBe(401);
    expect(unauth.body.code).toBe(ERROR_CODES.UNAUTHORIZED);
  });

  it("财务可读台账与采购单（审计追溯），但不可写采购与盘点（E3 修正）", async () => {
    const financeToken = await activeEmployee("库存财务", [ROLE_CODES.FINANCE], null, "Fin@123456");
    const ledger = await request(app).get("/api/v1/stock/inventories").set(auth(financeToken));
    expect(ledger.status).toBe(200);

    // B1：财务读采购单列表与详情应放行（成本审计链）
    const purchases = await request(app).get("/api/v1/stock/purchases").set(auth(financeToken));
    expect(purchases.status).toBe(200);
    const anyId = purchases.body.data.list[0]?.id as string | undefined;
    if (anyId) {
      const detail = await request(app).get(`/api/v1/stock/purchases/${anyId}`).set(auth(financeToken));
      expect(detail.status).toBe(200);
    }

    // 写门槛仍拒绝财务
    const create = await request(app).post("/api/v1/stock/purchases").set(auth(financeToken)).send({
      storeId: storeAId, items: [{ goodsId: goods1Id, quantity: 1, unitCost: 1 }],
    });
    expect(create.status).toBe(403);
    const count = await request(app).post("/api/v1/stock/inventory-counts").set(auth(financeToken)).send({
      storeId: storeAId, items: [{ goodsId: goods1Id, countedQuantity: 0 }],
    });
    expect(count.status).toBe(403);
  });

  it("经理 / 厨师长 / 副厨师长：本店采购建单与盘点录入（desktop 令牌）、跨店 403；核对只在管理端", async () => {
    const managerB = await activeEmployee("库存经理B", [ROLE_CODES.MANAGER], storeBId, "Mgr@123456");
    const chefB = await activeEmployee("库存厨师长B", [ROLE_CODES.HEAD_CHEF], storeBId, "Mgr@123456");
    const deputyB = await activeEmployee(
      "库存副厨师长B",
      [ROLE_CODES.DEPUTY_HEAD_CHEF],
      storeBId,
      "Mgr@123456",
    );
    const desktopTokens = [
      await activeEmployee("库存经理B桌", [ROLE_CODES.MANAGER], storeBId, "Mgr@123456", "desktop-cashier"),
      await activeEmployee("库存厨师长B桌", [ROLE_CODES.HEAD_CHEF], storeBId, "Mgr@123456", "desktop-cashier"),
      await activeEmployee(
        "库存副厨师长B桌",
        [ROLE_CODES.DEPUTY_HEAD_CHEF],
        storeBId,
        "Mgr@123456",
        "desktop-cashier",
      ),
    ];

    for (const token of [managerB, chefB, deputyB]) {
      // 网页端（管理端）本店建单 + 核对入库：放行
      const created = await request(app).post("/api/v1/stock/purchases").set(auth(token)).send({
        storeId: storeBId,
        items: [{ goodsId: goods1Id, quantity: 1, unitCost: 3 }],
      });
      expect(created.status).toBe(201);
      const orderId = created.body.data.id as string;
      const approved = await request(app)
        .post(`/api/v1/stock/purchases/${orderId}/approve`)
        .set(auth(token));
      expect(approved.status).toBe(200);

      // 越店写 → 403（功能权限已下放，数据范围仍按本店收口）
      const crossCreate = await request(app).post("/api/v1/stock/purchases").set(auth(token)).send({
        storeId: storeAId,
        items: [{ goodsId: goods1Id, quantity: 1, unitCost: 3 }],
      });
      expect(crossCreate.status).toBe(403);

      // 网页端令牌不能录入盘点单（录入只在桌面工作台）→ 403 来源端硬拦
      const webCount = await request(app).post("/api/v1/stock/inventory-counts").set(auth(token)).send({
        storeId: storeBId,
        items: [{ goodsId: goods1Id, countedQuantity: 5 }],
      });
      expect(webCount.status).toBe(403);
    }

    for (const desktopToken of desktopTokens) {
      // 桌面工作台令牌可本店录入盘点单
      const count = await request(app).post("/api/v1/stock/inventory-counts").set(auth(desktopToken)).send({
        storeId: storeBId,
        items: [{ goodsId: goods1Id, countedQuantity: 5 }],
      });
      expect(count.status, JSON.stringify(count.body)).toBe(201);
      expect(count.body.data.status).toBe("PENDING");
      const countId = count.body.data.id as string;

      // 桌面端不能核对（核对只在管理端）→ 403 来源端硬拦
      const desktopReview = await request(app)
        .post(`/api/v1/stock/inventory-counts/${countId}/review`)
        .set(auth(desktopToken))
        .send({ action: "CONFIRM" });
      expect(desktopReview.status).toBe(403);

      // 桌面端不能审核采购入库（核对只在管理端）→ 403 来源端硬拦
      const purchase = await request(app).post("/api/v1/stock/purchases").set(auth(desktopToken)).send({
        storeId: storeBId,
        items: [{ goodsId: goods1Id, quantity: 1, unitCost: 3 }],
      });
      expect(purchase.status).toBe(201);
      const desktopApprove = await request(app)
        .post(`/api/v1/stock/purchases/${purchase.body.data.id}/approve`)
        .set(auth(desktopToken));
      expect(desktopApprove.status).toBe(403);

      // 越店录入盘点 → 403
      const crossCount = await request(app).post("/api/v1/stock/inventory-counts").set(auth(desktopToken)).send({
        storeId: storeAId,
        items: [{ goodsId: goods1Id, countedQuantity: 0 }],
      });
      expect(crossCount.status).toBe(403);
    }
  });

  it("采购单列表按门店/状态过滤正确", async () => {
    const all = await request(app).post("/api/v1/stock/purchases").set(auth(superToken)).send({
      storeId: storeBId, items: [{ goodsId: goods2Id, quantity: 2, unitCost: 12.345 }],
    });
    expect(all.status).toBe(201);
    // B6：单号格式 PO-YYYYMMDD-6位补零序号
    expect(all.body.data.orderNo).toMatch(/^PO-\d{8}-\d{6}$/);
    // E5：单价 12.345 × 2 = 24.69，四舍五入到分，不走浮点累加
    expect(all.body.data.totalAmount).toBe(24.69);

    const approved = await request(app).get("/api/v1/stock/purchases?status=APPROVED").set(auth(superToken));
    expect(approved.status).toBe(200);
    expect(approved.body.data.list.every((r: { status: string }) => r.status === "APPROVED")).toBe(true);
    expect(approved.body.data.total).toBeGreaterThan(0);

    const storeA = await request(app).get(`/api/v1/stock/purchases?storeId=${storeAId}`).set(auth(superToken));
    expect(storeA.body.data.list.every((r: { storeId: string }) => r.storeId === storeAId)).toBe(true);
  });

  it("盘点单：录入只快照不改库存；核对确认按差额调账写流水；重复核对 409；驳回不改库存且原因必填", async () => {
    // 独立商品，避免与前面用例互相干扰：先给 B 店入库 10 斤
    const g = await request(app).post("/api/v1/store/goods").set(auth(superToken)).send({
      code: "STK_COUNT", name: "盘点测试原料", pricingType: "FIXED", unit: "斤",
      guidePrice: 10, minPrice: 1, maxPrice: 20,
    });
    expect(g.status).toBe(201);
    const gid = g.body.data.id as string;
    const purchase = await request(app).post("/api/v1/stock/purchases").set(auth(superToken)).send({
      storeId: storeBId, items: [{ goodsId: gid, quantity: 10, unitCost: 20 }],
    });
    expect(purchase.status).toBe(201);
    const approved = await request(app)
      .post(`/api/v1/stock/purchases/${purchase.body.data.id}/approve`).set(auth(superToken));
    expect(approved.status).toBe(200);

    const desktopToken = await activeEmployee(
      "盘点录入店长B", [ROLE_CODES.STORE_MANAGER], storeBId, "Mgr@123456", "desktop-cashier",
    );

    // 录入：重复商品行 → 400
    const dup = await request(app).post("/api/v1/stock/inventory-counts").set(auth(desktopToken)).send({
      storeId: storeBId,
      items: [
        { goodsId: gid, countedQuantity: 8 },
        { goodsId: gid, countedQuantity: 7 },
      ],
    });
    expect(dup.status).toBe(400);

    // 录入盘点单（实盘 8，账面 10）：PENDING，不改库存
    const created = await request(app).post("/api/v1/stock/inventory-counts").set(auth(desktopToken)).send({
      storeId: storeBId,
      note: "月度盘点",
      items: [{ goodsId: gid, countedQuantity: 8 }],
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.data.status).toBe("PENDING");
    expect(created.body.data.countNo).toMatch(/^IC-\d{8}-\d{6}$/);
    expect(created.body.data.source).toBe("desktop-workbench");
    expect(created.body.data.items[0]).toMatchObject({
      bookQuantity: 10, countedQuantity: 8, diff: -2, goodsName: "盘点测试原料", unit: "斤",
    });
    const countId = created.body.data.id as string;

    const ledgerAfterCreate = await request(app)
      .get(`/api/v1/stock/inventories?storeId=${storeBId}&keyword=盘点测试原料`).set(auth(superToken));
    expect(ledgerAfterCreate.body.data.list[0].quantity).toBe(10);

    // 驳回必须写原因
    const rejectNoNote = await request(app)
      .post(`/api/v1/stock/inventory-counts/${countId}/review`)
      .set(auth(superToken))
      .send({ action: "REJECT" });
    expect(rejectNoNote.status).toBe(400);

    // 核对确认（管理端 web 令牌）：按差额 -2 调账到 8，写 COUNT_ADJUST 流水
    const confirmed = await request(app)
      .post(`/api/v1/stock/inventory-counts/${countId}/review`)
      .set(auth(superToken))
      .send({ action: "CONFIRM", note: "核对无误" });
    expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);
    expect(confirmed.body.data.status).toBe("CONFIRMED");
    expect(confirmed.body.data.reviewedByName).toBeTruthy();
    expect(confirmed.body.data.reviewedSource).toBe("web");

    const ledger = await request(app)
      .get(`/api/v1/stock/inventories?storeId=${storeBId}&keyword=盘点测试原料`).set(auth(superToken));
    expect(ledger.body.data.list[0].quantity).toBe(8);

    const moves = await request(app)
      .get(`/api/v1/stock/inventory-movements?storeId=${storeBId}&goodsId=${gid}&type=COUNT_ADJUST`)
      .set(auth(superToken));
    expect(moves.body.data.total).toBe(1);
    expect(moves.body.data.list[0]).toMatchObject({
      qtyDelta: -2, refType: "INVENTORY_COUNT", refId: countId, source: "web",
    });
    expect(moves.body.data.list[0].reason).toContain("盘点核对");
    expect(moves.body.data.list[0].reason).toContain(created.body.data.countNo);

    // 已核对不可重复核对 → 409
    const again = await request(app)
      .post(`/api/v1/stock/inventory-counts/${countId}/review`)
      .set(auth(superToken))
      .send({ action: "CONFIRM" });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe(ERROR_CODES.CONFLICT);

    // 再录入一张（实盘 9，账面 8）→ 驳回：不改库存，保留驳回原因
    const second = await request(app).post("/api/v1/stock/inventory-counts").set(auth(desktopToken)).send({
      storeId: storeBId,
      items: [{ goodsId: gid, countedQuantity: 9 }],
    });
    expect(second.status).toBe(201);
    expect(second.body.data.items[0]).toMatchObject({ bookQuantity: 8, countedQuantity: 9, diff: 1 });
    const rejected = await request(app)
      .post(`/api/v1/stock/inventory-counts/${second.body.data.id}/review`)
      .set(auth(superToken))
      .send({ action: "REJECT", note: "实盘数与现场复核不一致" });
    expect(rejected.status).toBe(200);
    expect(rejected.body.data.status).toBe("REJECTED");
    expect(rejected.body.data.reviewNote).toBe("实盘数与现场复核不一致");

    const ledgerAfterReject = await request(app)
      .get(`/api/v1/stock/inventories?storeId=${storeBId}&keyword=盘点测试原料`).set(auth(superToken));
    expect(ledgerAfterReject.body.data.list[0].quantity).toBe(8);

    // 列表按状态过滤 + 详情含明细
    const pendingList = await request(app)
      .get(`/api/v1/stock/inventory-counts?storeId=${storeBId}&status=REJECTED`).set(auth(superToken));
    expect(pendingList.status).toBe(200);
    expect(pendingList.body.data.list.every((r: { status: string }) => r.status === "REJECTED")).toBe(true);
    const detail = await request(app)
      .get(`/api/v1/stock/inventory-counts/${second.body.data.id}`).set(auth(superToken));
    expect(detail.status).toBe(200);
    expect(detail.body.data.items).toHaveLength(1);
  });

  it("盘点单核对按差额调账：提交后发生的销售扣减不被覆盖", async () => {
    // 新商品：入库 10；录入盘点（实盘 9，账面 10，差 -1）；期间卖掉 2 份；核对确认后应为 10-2-1=7
    const g = await request(app).post("/api/v1/store/goods").set(auth(superToken)).send({
      code: "STK_COUNT2", name: "盘点差额原料", pricingType: "FIXED", unit: "份",
      guidePrice: 10, minPrice: 1, maxPrice: 20,
    });
    const gid = g.body.data.id as string;
    const purchase = await request(app).post("/api/v1/stock/purchases").set(auth(superToken)).send({
      storeId: storeAId, items: [{ goodsId: gid, quantity: 10, unitCost: 5 }],
    });
    await request(app).post(`/api/v1/stock/purchases/${purchase.body.data.id}/approve`).set(auth(superToken));

    const desktopToken = await activeEmployee(
      "盘点差额店长A", [ROLE_CODES.STORE_MANAGER], storeAId, "Mgr@123456", "desktop-cashier",
    );
    const count = await request(app).post("/api/v1/stock/inventory-counts").set(auth(desktopToken)).send({
      storeId: storeAId,
      items: [{ goodsId: gid, countedQuantity: 9 }],
    });
    expect(count.status).toBe(201);

    // 提交后发生销售扣减 2 份（挂门店商品 → 下单 → 收款）
    const sg = await request(app).post(`/api/v1/store/stores/${storeAId}/goods`)
      .set(auth(superToken)).send({ goodsId: gid, price: 10 });
    expect(sg.status).toBe(201);
    const order = await request(app).post("/api/v1/orders").set(auth(superToken)).send({
      storeId: storeAId, items: [{ storeGoodsId: sg.body.data.id, quantity: 2 }],
    });
    expect(order.status).toBe(201);
    const paid = await request(app).post(`/api/v1/orders/${order.body.data.id}/pay`).set(auth(superToken))
      .send({ paymentMethod: "CASH", receivedAmount: 20 });
    expect(paid.status).toBe(200);

    const reviewed = await request(app)
      .post(`/api/v1/stock/inventory-counts/${count.body.data.id}/review`)
      .set(auth(superToken))
      .send({ action: "CONFIRM" });
    expect(reviewed.status).toBe(200);
    const ledger = await request(app)
      .get(`/api/v1/stock/inventories?storeId=${storeAId}&keyword=盘点差额原料`).set(auth(superToken));
    expect(ledger.body.data.list[0].quantity).toBe(7);
  });

  it("B4 品牌停用商品不可采购", async () => {
    const disabled = await request(app).post("/api/v1/store/goods").set(auth(superToken)).send({
      code: "STK_DISABLED", name: "停用原料", pricingType: "FIXED", unit: "份",
      guidePrice: 5, minPrice: 1, maxPrice: 10,
    });
    expect(disabled.status).toBe(201);
    const gid = disabled.body.data.id as string;
    await request(app).patch(`/api/v1/store/goods/${gid}`).set(auth(superToken)).send({ status: "DISABLED" });
    const res = await request(app).post("/api/v1/stock/purchases").set(auth(superToken)).send({
      storeId: storeAId, items: [{ goodsId: gid, quantity: 1, unitCost: 1 }],
    });
    expect(res.status).toBe(400);
  });

  it("B2 并发首次入库同店同商品不撞唯一约束", async () => {
    // 新商品，确保首次入库；两笔不同采购单并发审核
    const g = await request(app).post("/api/v1/store/goods").set(auth(superToken)).send({
      code: "STK_CONC", name: "并发原料", pricingType: "FIXED", unit: "斤",
      guidePrice: 10, minPrice: 1, maxPrice: 100,
    });
    const gid = g.body.data.id as string;
    const p1 = await request(app).post("/api/v1/stock/purchases").set(auth(superToken)).send({
      storeId: storeAId, items: [{ goodsId: gid, quantity: 3, unitCost: 2 }],
    });
    const p2 = await request(app).post("/api/v1/stock/purchases").set(auth(superToken)).send({
      storeId: storeAId, items: [{ goodsId: gid, quantity: 5, unitCost: 4 }],
    });
    const results = await Promise.all([
      request(app).post(`/api/v1/stock/purchases/${p1.body.data.id}/approve`).set(auth(superToken)),
      request(app).post(`/api/v1/stock/purchases/${p2.body.data.id}/approve`).set(auth(superToken)),
    ]);
    expect(results.every((r) => r.status === 200)).toBe(true);
    const ledger = await request(app).get(`/api/v1/stock/inventories?storeId=${storeAId}`).set(auth(superToken));
    const row = ledger.body.data.list.find((r: { goodsId: string }) => r.goodsId === gid);
    expect(row.quantity).toBe(8);
    // 加权平均 (3*2 + 5*4)/8 = 26/8 = 3.25
    expect(row.avgCost).toBe(3.25);
  });

  it("收款业务事件扣减库存、退菜业务事件冲回，流水与账面同源", async () => {
    // 独立商品，避免与前面用例的库存数量互相干扰
    const g = await request(app).post("/api/v1/store/goods").set(auth(superToken)).send({
      code: "STK_SALE", name: "扣减测试菜", pricingType: "FIXED", unit: "份",
      guidePrice: 10, minPrice: 5, maxPrice: 20,
    });
    expect(g.status).toBe(201);
    const gid = g.body.data.id as string;

    const purchase = await request(app).post("/api/v1/stock/purchases").set(auth(superToken)).send({
      storeId: storeAId, items: [{ goodsId: gid, quantity: 5, unitCost: 2 }],
    });
    expect(purchase.status).toBe(201);
    const approved = await request(app)
      .post(`/api/v1/stock/purchases/${purchase.body.data.id}/approve`).set(auth(superToken));
    expect(approved.status).toBe(200);

    const sg = await request(app).post(`/api/v1/store/stores/${storeAId}/goods`)
      .set(auth(superToken)).send({ goodsId: gid, price: 10 });
    expect(sg.status).toBe(201);

    const created = await request(app).post("/api/v1/orders").set(auth(superToken)).send({
      storeId: storeAId, items: [{ storeGoodsId: sg.body.data.id, quantity: 2 }],
    });
    expect(created.status).toBe(201);
    const orderId = created.body.data.id as string;
    const orderItemId = created.body.data.items[0].id as string;

    const paid = await request(app).post(`/api/v1/orders/${orderId}/pay`).set(auth(superToken))
      .send({ paymentMethod: "CASH", receivedAmount: 20 });
    expect(paid.status).toBe(200);

    const ledger = await request(app).get(`/api/v1/stock/inventories?storeId=${storeAId}`).set(auth(superToken));
    const potato = ledger.body.data.list.find((r: { goodsId: string }) => r.goodsId === gid);
    expect(potato.quantity).toBe(3);
    expect(potato.avgCost).toBe(2);

    const saleMoves = await request(app)
      .get(`/api/v1/stock/inventory-movements?storeId=${storeAId}&goodsId=${gid}&type=SALE`)
      .set(auth(superToken));
    expect(saleMoves.body.data.total).toBe(1);
    expect(saleMoves.body.data.list[0]).toMatchObject({
      qtyDelta: -2, avgCostAfter: 2, refType: "ORDER", refId: orderId,
    });

    const adjusted = await request(app).post("/api/v1/order-adjustments").set(auth(superToken)).send({
      orderId, type: "RETURN_ITEM", reason: "测试退一份", items: [{ orderItemId, quantity: 1 }],
    });
    expect(adjusted.status).toBe(201);

    const after = await request(app).get(`/api/v1/stock/inventories?storeId=${storeAId}`).set(auth(superToken));
    expect(after.body.data.list.find((r: { goodsId: string }) => r.goodsId === gid).quantity).toBe(4);
    const returnMoves = await request(app)
      .get(`/api/v1/stock/inventory-movements?storeId=${storeAId}&goodsId=${gid}&type=RETURN`)
      .set(auth(superToken));
    expect(returnMoves.body.data.total).toBe(1);
    expect(returnMoves.body.data.list[0]).toMatchObject({
      qtyDelta: 1, refType: "ORDER_ADJUSTMENT", refId: adjusted.body.data.id,
    });
  });
});
