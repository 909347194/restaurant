/**
 * 集成测试：总部待办 · 近 N 日风控提醒（反结次数 + 退菜/售后金额）。
 * 覆盖：反结/划菜/售后调账三来源合并、近 7 天窗口排除旧数据、days 放宽到 30 包含旧数据、
 * 门店名称与排序、权限（店长 403 / 未登录 401）与 days 校验。
 */
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { ROLE_CODES, type HqRiskSummary } from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";

let superToken = "";
let managerToken = "";
let superId = "";
let storeAId = "";
let storeBId = "";
let storeGoodsAId = "";
let storeGoodsBId = "";

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const todayBj = () => new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);

async function login(employeeNo: string, password: string): Promise<string> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200) throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data.accessToken as string;
}

async function newStore(code: string, name: string, parentId: string): Promise<string> {
  const unit = await request(app).post("/api/v1/store/org-units").set(auth(superToken))
    .send({ code, name, type: "STORE", parentId });
  expect(unit.status).toBe(201);
  const store = await request(app).post("/api/v1/store/stores").set(auth(superToken))
    .send({ orgUnitId: unit.body.data.id });
  expect(store.status).toBe(201);
  return store.body.data.id as string;
}

/**
 * 建一张未收款单并写入「整行划菜」状态（退菜 SQL 与 voidOrderItem 落库结果同形），返回 orderId。
 * 划菜动作本身已有单独集成测试；这里只验证风控汇总对该事实字段的聚合口径。
 */
async function voidOrder(storeId: string, storeGoodsId: string, quantity: number, reason: string): Promise<string> {
  const created = await request(app).post("/api/v1/orders").set(auth(superToken)).send({
    storeId, tableNo: "R01", items: [{ storeGoodsId, quantity }],
  });
  expect(created.status).toBe(201);
  const orderId = created.body.data.id as string;
  await pool.query(
    `UPDATE order_items SET voided_quantity = $2, voided_amount = line_amount, voided_at = now(), void_reason = $3
     WHERE order_id = $1`,
    [orderId, quantity, reason],
  );
  return orderId;
}

async function risk(query = "", token = superToken) {
  return request(app).get(`/api/v1/reports/hq-risk-summary${query}`).set(auth(token));
}

beforeAll(async () => {
  await pool.query(
    `TRUNCATE TABLE settlement_events, daily_settlements, order_adjustments, order_adjustment_items,
       order_items, orders, store_goods, goods_scope, goods, categories, stores, org_closure,
       org_units, refresh_tokens, employees RESTART IDENTITY CASCADE`,
  );
  const hq = await seedHq();
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [seeded.employeeNo]);
  superToken = await login(seeded.employeeNo, SUPER_PASSWORD);
  const me = await request(app).get("/api/v1/auth/me").set(auth(superToken));
  superId = (me.body.data?.id ?? me.body.data?.employee?.id ?? "") as string;
  if (!superId) {
    const row = await pool.query("SELECT id FROM employees WHERE employee_no = $1", [seeded.employeeNo]);
    superId = row.rows[0].id as string;
  }

  storeAId = await newStore("RISK_A", "风控A店", hq.id);
  storeBId = await newStore("RISK_B", "风控B店", hq.id);

  const g = await request(app).post("/api/v1/store/goods").set(auth(superToken)).send({
    code: "RISK_GOODS", name: "风控测试菜", pricingType: "FIXED", unit: "份",
    guidePrice: 30, minPrice: 25, maxPrice: 35,
  });
  expect(g.status).toBe(201);
  for (const [storeId, key] of [[storeAId, "a"], [storeBId, "b"]] as const) {
    const sg = await request(app).post(`/api/v1/store/stores/${storeId}/goods`).set(auth(superToken))
      .send({ goodsId: g.body.data.id, price: 30 });
    expect(sg.status).toBe(201);
    if (key === "a") storeGoodsAId = sg.body.data.id as string;
    else storeGoodsBId = sg.body.data.id as string;
  }

  const phone = `135${String(Date.now()).slice(-8)}`;
  const created = await request(app).post("/api/v1/employees").set(auth(superToken)).send({
    name: "风控店长", phone, roles: [ROLE_CODES.STORE_MANAGER], storeId: storeAId,
    hireDate: "2026-01-01", monthlySalary: 8000, initialPassword: "Mgr@123456",
  });
  expect(created.status).toBe(201);
  const no = created.body.data.employeeNo as string;
  const firstMgr = await login(no, "Mgr@123456");
  const changed = await request(app).post("/api/v1/auth/change-password").set(auth(firstMgr))
    .send({ oldPassword: "Mgr@123456", newPassword: "MgrNew@123456" });
  expect(changed.status).toBe(200);
  managerToken = await login(no, "MgrNew@123456");

  // 近 7 天：A 店反结 1 次；A 店退菜 60（2×30）+ 售后调整 50
  const today = todayBj();
  const lockA = await request(app).post("/api/v1/settlements/lock").set(auth(superToken))
    .send({ storeId: storeAId, bizDate: today });
  expect(lockA.status).toBe(201);
  const unlockA = await request(app).post(`/api/v1/settlements/${lockA.body.data.id}/unlock`)
    .set(auth(superToken)).send({ reason: "风控测试反结" });
  expect(unlockA.status).toBe(200);
  const orderA = await voidOrder(storeAId, storeGoodsAId, 2, "客人退菜");
  await pool.query(
    `INSERT INTO order_adjustments (order_id, store_id, type, amount, reason, operator_id, operator_name)
     VALUES ($1, $2, 'REFUND', 50, '风控测试售后退款', $3, '超级管理员')`,
    [orderA, storeAId, superId],
  );

  // 10 天前（超出 7 天、在 30 天内）：B 店反结 1 次 + 退菜 30 + 售后调整 100
  const oldDay = todayBj();
  const oldBiz = new Date(Date.parse(`${oldDay}T00:00:00Z`) - 10 * 86_400_000).toISOString().slice(0, 10);
  const lockB = await request(app).post("/api/v1/settlements/lock").set(auth(superToken))
    .send({ storeId: storeBId, bizDate: oldBiz });
  expect(lockB.status).toBe(201);
  const unlockB = await request(app).post(`/api/v1/settlements/${lockB.body.data.id}/unlock`)
    .set(auth(superToken)).send({ reason: "历史反结" });
  expect(unlockB.status).toBe(200);
  await pool.query(
    "UPDATE settlement_events SET created_at = now() - interval '10 days' WHERE settlement_id = $1 AND action = 'UNLOCK'",
    [lockB.body.data.id],
  );
  const orderB = await voidOrder(storeBId, storeGoodsBId, 1, "历史退菜");
  await pool.query("UPDATE order_items SET voided_at = now() - interval '10 days' WHERE order_id = $1", [orderB]);
  await pool.query(
    `INSERT INTO order_adjustments (order_id, store_id, type, amount, reason, operator_id, operator_name, created_at)
     VALUES ($1, $2, 'REFUND', 100, '历史售后退款', $3, '超级管理员', now() - interval '10 days')`,
    [orderB, storeBId, superId],
  );
});

describe("总部待办·近 N 日风控提醒", () => {
  it("近 7 天只统计窗口内：反结 1 次、退菜/售后 110 元 2 笔（A 店）", async () => {
    const res = await risk();
    expect(res.status).toBe(200);
    const d = res.body.data as HqRiskSummary;
    expect(d.days).toBe(7);
    expect(d.unlockCount).toBe(1);
    expect(d.unlockStores).toEqual([{ storeId: storeAId, storeName: "风控A店", count: 1 }]);
    expect(d.refundAmount).toBe(110);
    expect(d.refundCount).toBe(2);
    expect(d.refundStores).toEqual([
      { storeId: storeAId, storeName: "风控A店", amount: 110, count: 2 },
    ]);
  });

  it("days=30 纳入 10 天前的旧数据；权限与参数校验生效", async () => {
    const res = await risk("?days=30");
    expect(res.status).toBe(200);
    const d = res.body.data as HqRiskSummary;
    expect(d.days).toBe(30);
    expect(d.unlockCount).toBe(2);
    expect(d.unlockStores.map((s) => `${s.storeName}:${s.count}`)).toEqual(
      expect.arrayContaining(["风控A店:1", "风控B店:1"]),
    );
    expect(d.refundAmount).toBe(240);
    expect(d.refundCount).toBe(4);
    const b = d.refundStores.find((s) => s.storeId === storeBId)!;
    expect(b).toEqual({ storeId: storeBId, storeName: "风控B店", amount: 130, count: 2 });

    // 仅 B 店参与范围时（用超管仍全部门店；这里只验证权限与参数）
    expect((await risk("?days=7", managerToken)).status).toBe(403);
    expect((await risk("?days=0")).status).toBe(400);
    expect((await risk("?days=31")).status).toBe(400);
    expect((await request(app).get("/api/v1/reports/hq-risk-summary")).status).toBe(401);
  });
});
