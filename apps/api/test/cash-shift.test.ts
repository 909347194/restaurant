/**
 * 集成测试：交班记录（渠道汇总 / 长短款 / 时间窗半开区间 / 重叠拦截 / 权限与数据范围）。
 * 跑在真实 PostgreSQL 测试库（restaurant_test）上。
 */
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { CASH_SHIFT_CHANNELS, ERROR_CODES, ROLE_CODES, type RoleCode } from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
let superToken = "";
let hqId = "";
let storeAId = "";
let storeBId = "";
let fixedGoodsSgId = "";
let seq = 0;

const tokenByRole = new Map<RoleCode, string>();

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

async function login(employeeNo: string, password: string): Promise<string> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200) throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data.accessToken as string;
}

async function newActiveEmployee(name: string, role: RoleCode, storeId?: string): Promise<string> {
  seq += 1;
  const phone = `137${String(Date.now()).slice(-6)}${String(seq).padStart(2, "0")}`;
  const created = await request(app)
    .post("/api/v1/employees")
    .set(auth(superToken))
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
  const changed = await request(app)
    .post("/api/v1/auth/change-password")
    .set(auth(first))
    .send({ oldPassword: "Init@123456", newPassword: "Active@123456" });
  expect(changed.status).toBe(200);
  return login(employeeNo, "Active@123456");
}

/** 下单并收款（默认收正好的金额；现金传实收以产生找零） */
async function paidOrder(
  amount: number,
  method: "CASH" | "WECHAT" | "ALIPAY" | "CARD" | "OTHER",
  received = amount,
): Promise<string> {
  const order = await request(app)
    .post("/api/v1/orders")
    .set(auth(superToken))
    .send({ storeId: storeAId, items: [{ storeGoodsId: fixedGoodsSgId, quantity: amount / 10 }] });
  expect(order.status).toBe(201);
  const paid = await request(app)
    .post(`/api/v1/orders/${order.body.data.id}/pay`)
    .set(auth(tokenByRole.get(ROLE_CODES.MANAGER)!))
    .send({ paymentMethod: method, receivedAmount: received });
  expect(paid.status).toBe(200);
  return order.body.data.id as string;
}

function createShift(body: Record<string, unknown>, token = tokenByRole.get(ROLE_CODES.MANAGER)!) {
  return request(app).post("/api/v1/cash-shifts").set(auth(token)).send(body);
}

beforeAll(async () => {
  await pool.query(
    `TRUNCATE TABLE order_items, orders, table_sessions, dining_tables, store_goods, goods_scope,
      goods, categories, stores, org_closure, org_units, refresh_tokens, employees RESTART IDENTITY CASCADE`,
  );
  const hq = await seedHq();
  hqId = hq.id;
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [seeded.employeeNo]);
  superToken = await login(seeded.employeeNo, SUPER_PASSWORD);

  async function newStore(code: string, name: string): Promise<string> {
    const unit = await request(app)
      .post("/api/v1/store/org-units")
      .set(auth(superToken))
      .send({ code, name, type: "STORE", parentId: hqId });
    expect(unit.status).toBe(201);
    const store = await request(app)
      .post("/api/v1/store/stores")
      .set(auth(superToken))
      .send({ orgUnitId: unit.body.data.id });
    expect(store.status).toBe(201);
    return store.body.data.id as string;
  }
  storeAId = await newStore("CS_STORE_A", "交班测试A店");
  storeBId = await newStore("CS_STORE_B", "交班测试B店");

  tokenByRole.set(ROLE_CODES.MANAGER, await newActiveEmployee("交班经理", ROLE_CODES.MANAGER, storeAId));
  tokenByRole.set(ROLE_CODES.STORE_MANAGER, await newActiveEmployee("交班店长", ROLE_CODES.STORE_MANAGER, storeAId));
  tokenByRole.set(ROLE_CODES.STAFF, await newActiveEmployee("交班员工", ROLE_CODES.STAFF, storeAId));
  tokenByRole.set(ROLE_CODES.HEAD_CHEF, await newActiveEmployee("交班厨师长", ROLE_CODES.HEAD_CHEF, storeAId));
  tokenByRole.set(ROLE_CODES.FINANCE, await newActiveEmployee("交班财务", ROLE_CODES.FINANCE));

  // 商品：10 元一份，方便按数量凑金额
  const g = await request(app)
    .post("/api/v1/store/goods")
    .set(auth(superToken))
    .send({ code: "CS_GOODS", name: "测试小菜", pricingType: "FIXED", unit: "份", guidePrice: 10, minPrice: 5, maxPrice: 20 });
  expect(g.status).toBe(201);
  const sg = await request(app)
    .post(`/api/v1/store/stores/${storeAId}/goods`)
    .set(auth(superToken))
    .send({ goodsId: g.body.data.id, price: 10 });
  expect(sg.status).toBe(201);
  fixedGoodsSgId = sg.body.data.id as string;
});

describe("交班：渠道汇总与长短款", () => {
  it("服务端按时间窗聚合各渠道（含找零与零值渠道），长短款 = 实收 - 备用金 - 应收", async () => {
    // 现金 30（收 50 找 20）+ 现金 20（收 20）+ 微信 40；另有一张取消单不计入
    await paidOrder(30, "CASH", 50);
    await paidOrder(20, "CASH", 20);
    await paidOrder(40, "WECHAT", 40);
    const cancelled = await request(app)
      .post("/api/v1/orders")
      .set(auth(superToken))
      .send({ storeId: storeAId, items: [{ storeGoodsId: fixedGoodsSgId, quantity: 5 }] });
    expect(cancelled.status).toBe(201);
    const cancelRes = await request(app)
      .patch(`/api/v1/orders/${cancelled.body.data.id}/status`)
      .set(auth(tokenByRole.get(ROLE_CODES.MANAGER)!))
      .send({ status: "CANCELLED", reason: "交班前取消空单" });
    expect(cancelRes.status).toBe(200);

    const now = Date.now();
    const res = await createShift({
      storeId: storeAId,
      startedAt: new Date(now - 3600_000).toISOString(),
      endedAt: new Date(now).toISOString(),
      cashFloat: 100,
      cashCounted: 140,
      remark: "晚班交班",
    });
    expect(res.status).toBe(201);
    const report = res.body.data;
    expect(report).toMatchObject({
      storeId: storeAId,
      cashierName: "交班经理",
      cashExpected: 50,
      cashFloat: 100,
      cashCounted: 140,
      cashDiff: -10, // 短款 10 元：如实落库，不与其他渠道互抵
      remark: "晚班交班",
    });
    // 渠道固定 6 类、顺序稳定、零值补齐
    expect(report.channelSummary.map((c: { channel: string }) => c.channel)).toEqual([...CASH_SHIFT_CHANNELS]);
    const byChannel = Object.fromEntries(
      report.channelSummary.map((c: { channel: string; count: number; amount: number; changeAmount: number }) => [c.channel, c]),
    ) as Record<string, { count: number; amount: number; changeAmount: number }>;
    expect(byChannel.CASH).toEqual({ channel: "CASH", count: 2, amount: 50, changeAmount: 20 });
    expect(byChannel.WECHAT).toEqual({ channel: "WECHAT", count: 1, amount: 40, changeAmount: 0 });
    expect(byChannel.ALIPAY).toMatchObject({ count: 0, amount: 0 });
    expect(byChannel.SELF_SERVICE).toMatchObject({ count: 0, amount: 0 });
  });

  it("时间窗是半开区间：结束时刻恰好收款的订单不计入，窗外已收款订单也不计入", async () => {
    const paidId = await paidOrder(30, "CASH", 30);
    // 把收款时间挪到 3 天前
    const threeDaysAgo = new Date(Date.now() - 3 * 86_400_000);
    await pool.query("UPDATE orders SET paid_at = $1 WHERE id = $2", [threeDaysAgo.toISOString(), paidId]);

    // 该窗口只应包含这一笔（且验证窗口起点/终点可精确命中）
    const startedAt = new Date(threeDaysAgo.getTime() - 60_000);
    const endedAt = new Date(threeDaysAgo.getTime() + 60_000);
    const res = await createShift({
      storeId: storeAId,
      startedAt: startedAt.toISOString(),
      endedAt: endedAt.toISOString(),
      cashFloat: 0,
      cashCounted: 30,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.data).toMatchObject({ cashExpected: 30, cashDiff: 0 });

    // 半开区间：另起一笔，收款时间恰好等于窗口终点 → 不计入
    const boundaryId = await paidOrder(10, "CASH", 10);
    const boundaryAt = new Date(Date.now() - 2 * 86_400_000);
    await pool.query("UPDATE orders SET paid_at = $1 WHERE id = $2", [boundaryAt.toISOString(), boundaryId]);
    const beforeBoundary = await createShift({
      storeId: storeAId,
      startedAt: new Date(boundaryAt.getTime() - 3600_000).toISOString(),
      endedAt: boundaryAt.toISOString(),
      cashFloat: 0,
      cashCounted: 0,
    });
    expect(beforeBoundary.status).toBe(201);
    expect(beforeBoundary.body.data.cashExpected).toBe(0);
  });

  it("同店时间窗重叠 409；首尾相接允许；结束时间晚于当前 400", async () => {
    const now = Date.now();
    const a = await createShift({
      storeId: storeAId,
      startedAt: new Date(now - 5 * 3600_000).toISOString(),
      endedAt: new Date(now - 4 * 3600_000).toISOString(),
      cashFloat: 0,
      cashCounted: 0,
    });
    expect(a.status).toBe(201);

    const overlap = await createShift({
      storeId: storeAId,
      startedAt: new Date(now - 4.5 * 3600_000).toISOString(),
      endedAt: new Date(now - 3 * 3600_000).toISOString(),
      cashFloat: 0,
      cashCounted: 0,
    });
    expect(overlap.status).toBe(409);
    expect(overlap.body.code).toBe(ERROR_CODES.CONFLICT);

    // 首尾相接（上一班结束 = 下一班开始）不算重叠
    const touching = await createShift({
      storeId: storeAId,
      startedAt: new Date(now - 4 * 3600_000).toISOString(),
      endedAt: new Date(now - 3 * 3600_000).toISOString(),
      cashFloat: 0,
      cashCounted: 0,
    });
    expect(touching.status).toBe(201);

    const future = await createShift({
      storeId: storeAId,
      startedAt: new Date(now - 3600_000).toISOString(),
      endedAt: new Date(now + 10 * 60_000).toISOString(),
      cashFloat: 0,
      cashCounted: 0,
    });
    expect(future.status).toBe(400);
    expect(future.body.code).toBe(ERROR_CODES.VALIDATION_FAILED);
  });
});

describe("交班：权限与数据范围", () => {
  const window = () => {
    const now = Date.now();
    return {
      storeId: storeAId,
      startedAt: new Date(now - 6 * 3600_000).toISOString(),
      endedAt: new Date(now - 5.5 * 3600_000).toISOString(),
      cashFloat: 0,
      cashCounted: 0,
    };
  };

  it("写门槛 POS_ACCESS.cashier：店长/经理可交班，员工/厨师长/财务 403", async () => {
    for (const role of [ROLE_CODES.STAFF, ROLE_CODES.HEAD_CHEF, ROLE_CODES.FINANCE]) {
      const res = await createShift(window(), tokenByRole.get(role)!);
      expect(res.status, `${role} 应被拒绝`).toBe(403);
      expect(res.body.code).toBe(ERROR_CODES.FORBIDDEN);
    }
    const byStoreManager = await createShift(window(), tokenByRole.get(ROLE_CODES.STORE_MANAGER)!);
    expect(byStoreManager.status).toBe(201);
  });

  it("读门槛 POS_ACCESS.shiftRead：店长/经理/财务/超管可读，员工/厨师长 403；越店 403", async () => {
    const now = Date.now();
    const query = `storeId=${storeAId}&from=${encodeURIComponent(new Date(now - 24 * 3600_000).toISOString())}&to=${encodeURIComponent(new Date(now).toISOString())}`;

    for (const role of [ROLE_CODES.STORE_MANAGER, ROLE_CODES.MANAGER, ROLE_CODES.FINANCE, ROLE_CODES.SUPER_ADMIN]) {
      const token = role === ROLE_CODES.SUPER_ADMIN ? superToken : tokenByRole.get(role)!;
      const res = await request(app).get(`/api/v1/cash-shifts?${query}`).set(auth(token));
      expect(res.status, `${role} 应可读`).toBe(200);
      expect(res.body.data.length).toBeGreaterThanOrEqual(1);
    }
    for (const role of [ROLE_CODES.STAFF, ROLE_CODES.HEAD_CHEF]) {
      const res = await request(app).get(`/api/v1/cash-shifts?${query}`).set(auth(tokenByRole.get(role)!));
      expect(res.status, `${role} 应被拒绝`).toBe(403);
    }

    // 越店：A 店店长查 B 店 → 403；财务跨店可读
    const cross = await request(app).get(`/api/v1/cash-shifts?storeId=${storeBId}`).set(auth(tokenByRole.get(ROLE_CODES.STORE_MANAGER)!));
    expect(cross.status).toBe(403);
    const financeCross = await request(app).get(`/api/v1/cash-shifts?storeId=${storeBId}`).set(auth(tokenByRole.get(ROLE_CODES.FINANCE)!));
    expect(financeCross.status).toBe(200);

    // 详情：财务可读，员工 403
    const list = await request(app).get(`/api/v1/cash-shifts?${query}`).set(auth(tokenByRole.get(ROLE_CODES.FINANCE)!));
    const id = list.body.data[0].id as string;
    const detail = await request(app).get(`/api/v1/cash-shifts/${id}`).set(auth(tokenByRole.get(ROLE_CODES.FINANCE)!));
    expect(detail.status).toBe(200);
    expect(detail.body.data.id).toBe(id);
    const detailByStaff = await request(app).get(`/api/v1/cash-shifts/${id}`).set(auth(tokenByRole.get(ROLE_CODES.STAFF)!));
    expect(detailByStaff.status).toBe(403);
  });
});
