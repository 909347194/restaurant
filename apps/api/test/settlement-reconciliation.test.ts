/**
 * 集成测试：日结对账（轻量对账：渠道流水号 + 对账清单）。
 * 覆盖：收款登记渠道流水号（落库/去空白/现金忽略/超长与空白拒绝）；
 *       对账清单明细与按支付方式汇总、缺流水号标记、与日结单同口径（按订单业务归属日）、
 *       锁定状态带出、越店 403、角色门槛、非法参数 400。
 * 跑在真实 PostgreSQL 测试库（restaurant_test）上。
 */
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { SETTLEMENT_STATUS, beijingBizDate } from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
let superToken = "";
let hqId = "";
let storeAId = "";
let storeBId = "";
let goodsSgA = "";
let goodsSgB = "";
let managerA: string;
let managerB: string;
let financeToken: string;
let staffToken: string;

async function login(employeeNo: string, password: string): Promise<string> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200) throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data.accessToken as string;
}
function auth(token: string) { return { Authorization: `Bearer ${token}` }; }

async function activeEmployee(name: string, roles: string[], storeId: string | null, password: string): Promise<string> {
  const phone = `137${String(Date.now()).slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;
  const created = await request(app).post("/api/v1/employees").set(auth(superToken)).send({
    name, phone, roles, ...(storeId ? { storeId } : {}),
    hireDate: "2026-01-01", monthlySalary: 8000, initialPassword: "Init@123456",
  });
  expect(created.status).toBe(201);
  const employeeNo = created.body.data.employeeNo as string;
  const first = await login(employeeNo, "Init@123456");
  const changed = await request(app).post("/api/v1/auth/change-password").set(auth(first)).send({
    oldPassword: "Init@123456", newPassword: password,
  });
  expect(changed.status).toBe(200);
  return login(employeeNo, password);
}

async function newStore(code: string, name: string): Promise<string> {
  const unit = await request(app).post("/api/v1/store/org-units").set(auth(superToken))
    .send({ code, name, type: "STORE", parentId: hqId });
  expect(unit.status).toBe(201);
  const store = await request(app).post("/api/v1/store/stores").set(auth(superToken))
    .send({ orgUnitId: unit.body.data.id });
  expect(store.status).toBe(201);
  return store.body.data.id as string;
}

async function newGoods(code: string, name: string): Promise<string> {
  const g = await request(app).post("/api/v1/store/goods").set(auth(superToken))
    .send({ code, name, pricingType: "FIXED", unit: "份", guidePrice: 20, minPrice: 15, maxPrice: 25 });
  expect(g.status).toBe(201);
  return g.body.data.id as string;
}

/** 建一张 CREATED 订单（单价 20），返回订单详情 */
async function createOrder(storeId: string, storeGoodsId: string): Promise<any> {
  const res = await request(app).post("/api/v1/orders").set(auth(superToken)).send({
    storeId,
    items: [{ storeGoodsId, quantity: 1 }],
  });
  expect(res.status).toBe(201);
  return res.body.data;
}

async function pay(orderId: string, body: Record<string, unknown>) {
  return request(app).post(`/api/v1/orders/${orderId}/pay`).set(auth(superToken)).send(body);
}

beforeAll(async () => {
  await pool.query(
    `TRUNCATE TABLE settlement_events, daily_settlements,
       order_items, orders, store_goods, goods_scope, goods, categories, stores, org_closure,
       org_units, refresh_tokens, employees RESTART IDENTITY CASCADE`,
  );
  const hq = await seedHq();
  hqId = hq.id;
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [seeded.employeeNo]);
  superToken = await login(seeded.employeeNo, SUPER_PASSWORD);

  storeAId = await newStore("REC_A", "对账测试A店");
  storeBId = await newStore("REC_B", "对账测试B店");

  const goodsA = await newGoods("REC_G_A", "对账菜A");
  const goodsB = await newGoods("REC_G_B", "对账菜B");
  const sgA = await request(app).post(`/api/v1/store/stores/${storeAId}/goods`).set(auth(superToken))
    .send({ goodsId: goodsA, price: 20 });
  expect(sgA.status).toBe(201);
  goodsSgA = sgA.body.data.id as string;
  const sgB = await request(app).post(`/api/v1/store/stores/${storeBId}/goods`).set(auth(superToken))
    .send({ goodsId: goodsB, price: 20 });
  expect(sgB.status).toBe(201);
  goodsSgB = sgB.body.data.id as string;

  managerA = await activeEmployee("对账A店长", ["STORE_MANAGER"], storeAId, "Mgr@123456");
  managerB = await activeEmployee("对账B店长", ["STORE_MANAGER"], storeBId, "Mgr@123456");
  financeToken = await activeEmployee("对账财务", ["FINANCE"], null, "Fin@123456");
  staffToken = await activeEmployee("对账员工", ["STAFF"], storeAId, "Stf@123456");
});

describe("收款登记渠道流水号", () => {
  it("微信收款登记流水号：去空白后落库并在订单详情返回", async () => {
    const order = await createOrder(storeAId, goodsSgA);
    const res = await pay(order.id, {
      paymentMethod: "WECHAT",
      receivedAmount: 20,
      channelTxnNo: "  4200001234202612280001  ",
    });
    expect(res.status).toBe(200);
    expect(res.body.data.channelTxnNo).toBe("4200001234202612280001");

    const detail = await request(app).get(`/api/v1/orders/${order.id}`).set(auth(superToken));
    expect(detail.status).toBe(200);
    expect(detail.body.data.channelTxnNo).toBe("4200001234202612280001");
  });

  it("未登记流水号仍可收款（兼容旧端/历史流程），字段为 null", async () => {
    const order = await createOrder(storeAId, goodsSgA);
    const res = await pay(order.id, { paymentMethod: "WECHAT", receivedAmount: 20 });
    expect(res.status).toBe(200);
    expect(res.body.data.channelTxnNo).toBeNull();
  });

  it("现金收款忽略渠道流水号（落 null），且找零由服务端计算", async () => {
    const order = await createOrder(storeAId, goodsSgA);
    const res = await pay(order.id, {
      paymentMethod: "CASH",
      receivedAmount: 50,
      channelTxnNo: "SHOULD-NOT-STORE",
    });
    expect(res.status).toBe(200);
    expect(res.body.data.channelTxnNo).toBeNull();
    expect(res.body.data.changeAmount).toBe(30);
  });

  it("空白 / 超长流水号被拒绝（400）", async () => {
    const order1 = await createOrder(storeAId, goodsSgA);
    const blank = await pay(order1.id, { paymentMethod: "ALIPAY", receivedAmount: 20, channelTxnNo: "   " });
    expect(blank.status).toBe(400);

    const order2 = await createOrder(storeAId, goodsSgA);
    const tooLong = await pay(order2.id, {
      paymentMethod: "ALIPAY",
      receivedAmount: 20,
      channelTxnNo: "X".repeat(65),
    });
    expect(tooLong.status).toBe(400);

    // 被拒的收款没有改变订单状态
    const detail = await request(app).get(`/api/v1/orders/${order2.id}`).set(auth(superToken));
    expect(detail.body.data.status).toBe("CREATED");
  });
});

describe("日结对账清单", () => {
  let today: string;
  let alipayOrderNo = "";
  let wechatNoTxnOrderNo = "";

  it("某营业日清单：明细 + 按支付方式汇总 + 缺流水号标记", async () => {
    // 前面 4 个 describe 用例已给 A 店留下：WECHAT 有流水号 ×1、WECHAT 无流水号 ×1、CASH ×1；这里再补一单 ALIPAY 有流水号
    const order = await createOrder(storeAId, goodsSgA);
    today = beijingBizDate(new Date(order.createdAt));
    const res = await pay(order.id, {
      paymentMethod: "ALIPAY",
      receivedAmount: 20,
      channelTxnNo: "2026122822001400001",
    });
    expect(res.status).toBe(200);
    alipayOrderNo = order.orderNo;

    // 未收款单不计入；B 店的已收款单不计入 A 店
    await createOrder(storeAId, goodsSgA);
    const bOrder = await createOrder(storeBId, goodsSgB);
    const bPaid = await pay(bOrder.id, { paymentMethod: "WECHAT", receivedAmount: 20 });
    expect(bPaid.status).toBe(200);
    wechatNoTxnOrderNo = bOrder.orderNo;

    const recon = await request(app)
      .get(`/api/v1/settlements/reconciliation?storeId=${storeAId}&bizDate=${today}`)
      .set(auth(financeToken));
    expect(recon.status).toBe(200);
    const data = recon.body.data;
    expect(data.storeId).toBe(storeAId);
    expect(data.storeName).toBe("对账测试A店");
    expect(data.bizDate).toBe(today);
    expect(data.settlementStatus).toBe(SETTLEMENT_STATUS.OPEN);
    expect(data.rows).toHaveLength(4);

    const byMethod = Object.fromEntries(
      data.summary.byMethod.map((m: any) => [m.paymentMethod, m]),
    );
    expect(byMethod.WECHAT).toMatchObject({ orderCount: 2, totalAmount: 40, missingChannelTxnCount: 1 });
    expect(byMethod.ALIPAY).toMatchObject({ orderCount: 1, totalAmount: 20, missingChannelTxnCount: 0 });
    expect(byMethod.CASH).toMatchObject({ orderCount: 1, totalAmount: 20, receivedAmount: 50, missingChannelTxnCount: 0 });
    expect(data.summary).toMatchObject({ orderCount: 4, totalAmount: 80, missingChannelTxnCount: 1 });

    // 明细字段：有流水号 → missing=false；无流水号（微信）→ missing=true；现金 → missing=false
    const alipay = data.rows.find((r: any) => r.orderNo === alipayOrderNo);
    expect(alipay).toMatchObject({
      paymentMethod: "ALIPAY",
      channelTxnNo: "2026122822001400001",
      missingChannelTxn: false,
      totalAmount: 20,
      receivedAmount: 20,
    });
    expect(alipay.paidAt).toBeTruthy();
    const cash = data.rows.find((r: any) => r.paymentMethod === "CASH");
    expect(cash).toMatchObject({ missingChannelTxn: false, channelTxnNo: null, receivedAmount: 50, changeAmount: 30 });
    const wechatRows = data.rows.filter((r: any) => r.paymentMethod === "WECHAT");
    expect(wechatRows).toHaveLength(2);
    expect(wechatRows.find((r: any) => r.missingChannelTxn)).toMatchObject({
      missingChannelTxn: true,
      channelTxnNo: null,
    });
    expect(wechatRows.find((r: any) => !r.missingChannelTxn)).toMatchObject({
      missingChannelTxn: false,
      channelTxnNo: "4200001234202612280001",
    });
    // B 店的单不出现在 A 店清单（用来对照的 B 店订单号不应命中）
    expect(data.rows.some((r: any) => r.orderNo === wechatNoTxnOrderNo)).toBe(false);
  });

  it("锁定状态随日结单带出（LOCKED + 锁定人）", async () => {
    const lock = await request(app).post("/api/v1/settlements/lock").set(auth(managerA))
      .send({ storeId: storeAId, bizDate: today });
    expect(lock.status).toBe(201);

    const recon = await request(app)
      .get(`/api/v1/settlements/reconciliation?storeId=${storeAId}&bizDate=${today}`)
      .set(auth(managerA));
    expect(recon.status).toBe(200);
    expect(recon.body.data.settlementStatus).toBe(SETTLEMENT_STATUS.LOCKED);
    expect(recon.body.data.lockedAt).toBeTruthy();
    expect(recon.body.data.lockedByName).toBe("对账A店长");
  });

  it("口径与日结一致：跨日收款单按下单日归属；空日返回 0 笔", async () => {
    // 造一张昨天的单（把 created_at 回填为北京昨天 12:00），今天收款
    const order = await createOrder(storeAId, goodsSgA);
    const yesterdayNoon = new Date(Date.now() - 24 * 3600 * 1000);
    yesterdayNoon.setUTCHours(4, 0, 0, 0); // 北京 12:00
    await pool.query("UPDATE orders SET created_at = $1 WHERE id = $2", [yesterdayNoon, order.id]);
    const paid = await pay(order.id, { paymentMethod: "WECHAT", receivedAmount: 20, channelTxnNo: "CROSS-DAY-001" });
    expect(paid.status).toBe(200);

    const yesterday = beijingBizDate(yesterdayNoon);
    const reconYesterday = await request(app)
      .get(`/api/v1/settlements/reconciliation?storeId=${storeAId}&bizDate=${yesterday}`)
      .set(auth(superToken));
    expect(reconYesterday.status).toBe(200);
    expect(reconYesterday.body.data.rows.map((r: any) => r.orderNo)).toContain(order.orderNo);

    // 今天（含刚补齐的 ALIPAY 单）不包含这张昨天的单
    const reconToday = await request(app)
      .get(`/api/v1/settlements/reconciliation?storeId=${storeAId}&bizDate=${today}`)
      .set(auth(superToken));
    expect(reconToday.body.data.rows.map((r: any) => r.orderNo)).not.toContain(order.orderNo);

    // 没有任何订单的营业日：0 笔、汇总为 0
    const empty = await request(app)
      .get(`/api/v1/settlements/reconciliation?storeId=${storeAId}&bizDate=2026-01-15`)
      .set(auth(superToken));
    expect(empty.status).toBe(200);
    expect(empty.body.data.rows).toEqual([]);
    expect(empty.body.data.summary).toMatchObject({
      orderCount: 0, totalAmount: 0, receivedAmount: 0, missingChannelTxnCount: 0, byMethod: [],
    });
  });

  it("数据范围与角色：越店 403、员工 403、财务可读本店范围外、店长仅本店", async () => {
    // 店长 B 查询 A 店 → 403
    const cross = await request(app)
      .get(`/api/v1/settlements/reconciliation?storeId=${storeAId}&bizDate=${today}`)
      .set(auth(managerB));
    expect(cross.status).toBe(403);

    // 员工无 settlement:read → 403
    const staff = await request(app)
      .get(`/api/v1/settlements/reconciliation?storeId=${storeAId}&bizDate=${today}`)
      .set(auth(staffToken));
    expect(staff.status).toBe(403);

    // 财务可读任意店
    const finance = await request(app)
      .get(`/api/v1/settlements/reconciliation?storeId=${storeBId}&bizDate=${today}`)
      .set(auth(financeToken));
    expect(finance.status).toBe(200);
    expect(finance.body.data.rows.length).toBeGreaterThanOrEqual(1);

    // 店长 A 读本店 → 200
    const own = await request(app)
      .get(`/api/v1/settlements/reconciliation?storeId=${storeAId}&bizDate=${today}`)
      .set(auth(managerA));
    expect(own.status).toBe(200);
  });

  it("参数校验：缺 storeId / 非法日期 → 400", async () => {
    const missing = await request(app)
      .get(`/api/v1/settlements/reconciliation?bizDate=${today}`)
      .set(auth(superToken));
    expect(missing.status).toBe(400);

    const badDate = await request(app)
      .get(`/api/v1/settlements/reconciliation?storeId=${storeAId}&bizDate=2026-02-30`)
      .set(auth(superToken));
    expect(badDate.status).toBe(400);

    const badStore = await request(app)
      .get(`/api/v1/settlements/reconciliation?storeId=not-a-uuid&bizDate=${today}`)
      .set(auth(superToken));
    expect(badStore.status).toBe(400);
  });
});
describe("补录渠道流水号（对账闭环）", () => {
  let todayB = "";

  async function paidOrder(
    storeId: string,
    storeGoodsId: string,
    body: Record<string, unknown>,
  ): Promise<{ id: string; createdAt: string }> {
    const order = await createOrder(storeId, storeGoodsId);
    const res = await pay(order.id, body);
    expect(res.status).toBe(200);
    return { id: order.id as string, createdAt: order.createdAt as string };
  }

  function backfill(orderId: string, token: string, channelTxnNo: string) {
    return request(app)
      .patch(`/api/v1/orders/${orderId}/channel-txn-no`)
      .set(auth(token))
      .send({ channelTxnNo });
  }

  it("店长可为本店已收款渠道单补录：详情带出、清单缺流水号清零、操作日志记录前后快照", async () => {
    const target = await paidOrder(storeBId, goodsSgB, { paymentMethod: "WECHAT", receivedAmount: 20 });
    todayB = beijingBizDate(new Date(target.createdAt));

    const reconBefore = await request(app)
      .get(`/api/v1/settlements/reconciliation?storeId=${storeBId}&bizDate=${todayB}`)
      .set(auth(managerB));
    expect(reconBefore.status).toBe(200);
    const missingBefore = reconBefore.body.data.summary.missingChannelTxnCount as number;
    expect(
      reconBefore.body.data.rows.find((r: any) => r.orderId === target.id),
    ).toMatchObject({ missingChannelTxn: true, channelTxnNo: null });

    const res = await backfill(target.id, managerB, "  4200009999202612290001 ");
    expect(res.status).toBe(200);
    expect(res.body.data.channelTxnNo).toBe("4200009999202612290001");

    const detail = await request(app).get(`/api/v1/orders/${target.id}`).set(auth(superToken));
    expect(detail.status).toBe(200);
    expect(detail.body.data.channelTxnNo).toBe("4200009999202612290001");

    const reconAfter = await request(app)
      .get(`/api/v1/settlements/reconciliation?storeId=${storeBId}&bizDate=${todayB}`)
      .set(auth(managerB));
    expect(reconAfter.body.data.summary.missingChannelTxnCount).toBe(missingBefore - 1);
    expect(
      reconAfter.body.data.rows.find((r: any) => r.orderId === target.id),
    ).toMatchObject({ missingChannelTxn: false, channelTxnNo: "4200009999202612290001" });

    const logs = await pool.query(
      "SELECT target_type, target_id, before, after, operator_name FROM operation_logs WHERE action = 'CHANNEL_TXN_BACKFILL' AND target_id = $1",
      [target.id],
    );
    expect(logs.rows).toHaveLength(1);
    expect(logs.rows[0].target_type).toBe("ORDER");
    expect(logs.rows[0].operator_name).toBe("对账B店长");
    expect(logs.rows[0].before).toEqual({ channelTxnNo: null });
    expect(logs.rows[0].after).toEqual({ channelTxnNo: "4200009999202612290001" });
  });

  it("相同值重复补录幂等（不新增日志）；改成新值后 before = 上一次值", async () => {
    const target = await paidOrder(storeBId, goodsSgB, { paymentMethod: "ALIPAY", receivedAmount: 20 });
    const first = await backfill(target.id, managerB, "ALI-001");
    expect(first.status).toBe(200);

    const same = await backfill(target.id, managerB, "ALI-001");
    expect(same.status).toBe(200);
    expect(same.body.data.channelTxnNo).toBe("ALI-001");
    const logsSame = await pool.query(
      "SELECT 1 FROM operation_logs WHERE action = 'CHANNEL_TXN_BACKFILL' AND target_id = $1",
      [target.id],
    );
    expect(logsSame.rows).toHaveLength(1);

    const changed = await backfill(target.id, managerB, "ALI-002");
    expect(changed.status).toBe(200);
    const logs = await pool.query(
      "SELECT before, after FROM operation_logs WHERE action = 'CHANNEL_TXN_BACKFILL' AND target_id = $1 ORDER BY created_at ASC",
      [target.id],
    );
    expect(logs.rows).toHaveLength(2);
    expect(logs.rows[1].before).toEqual({ channelTxnNo: "ALI-001" });
    expect(logs.rows[1].after).toEqual({ channelTxnNo: "ALI-002" });
  });

  it("权限：超管可跨店补录；财务 / 员工 403；他店店长 403；未登录 401", async () => {
    const order = await paidOrder(storeBId, goodsSgB, { paymentMethod: "CARD", receivedAmount: 20 });

    const bySuper = await backfill(order.id, superToken, "CARD-001");
    expect(bySuper.status).toBe(200);

    for (const token of [financeToken, staffToken, managerA]) {
      expect((await backfill(order.id, token, "CARD-002")).status).toBe(403);
    }
    const anonymous = await request(app)
      .patch(`/api/v1/orders/${order.id}/channel-txn-no`)
      .send({ channelTxnNo: "CARD-003" });
    expect(anonymous.status).toBe(401);
  });

  it("非渠道收款 / 未收款 / 参数非法 / 订单不存在 → 400 / 409 / 400 / 404", async () => {
    const cash = await paidOrder(storeBId, goodsSgB, { paymentMethod: "CASH", receivedAmount: 20 });
    expect((await backfill(cash.id, managerB, "CASH-001")).status).toBe(400);

    const other = await paidOrder(storeBId, goodsSgB, { paymentMethod: "OTHER", receivedAmount: 20 });
    expect((await backfill(other.id, managerB, "OTHER-001")).status).toBe(400);

    const created = await createOrder(storeBId, goodsSgB);
    expect((await backfill(created.id, managerB, "UNPAID-001")).status).toBe(409);

    const alipay = await paidOrder(storeBId, goodsSgB, { paymentMethod: "ALIPAY", receivedAmount: 20 });
    expect((await backfill(alipay.id, managerB, "   ")).status).toBe(400);
    expect((await backfill(alipay.id, managerB, "X".repeat(65))).status).toBe(400);

    expect(
      (
        await backfill("00000000-0000-4000-8000-000000000000", managerB, "GHOST-001")
      ).status,
    ).toBe(404);
  });

  it("日结锁定后补录 409；闸门按订单业务归属日（下单日）判断，不看操作当天", async () => {
    // 先备一张今天的微信单（今天稍后会被锁定，用于验证当天锁定后的 409）
    const todayOrder = await paidOrder(storeBId, goodsSgB, { paymentMethod: "WECHAT", receivedAmount: 20 });

    // 再备一张前天的跨日单（把 created_at 回填到前天北京 12:00）
    const cross = await createOrder(storeBId, goodsSgB);
    const dayBefore = new Date(Date.now() - 2 * 24 * 3600 * 1000);
    dayBefore.setUTCHours(4, 0, 0, 0); // 北京 12:00
    await pool.query("UPDATE orders SET created_at = $1 WHERE id = $2", [dayBefore, cross.id]);
    const paidCross = await pay(cross.id, { paymentMethod: "WECHAT", receivedAmount: 20 });
    expect(paidCross.status).toBe(200);
    const crossBizDate = beijingBizDate(dayBefore);

    // 锁定「今天」：今天的单补录 409；但前天归属的跨日单不受影响，仍可补录
    const lockToday = await request(app)
      .post("/api/v1/settlements/lock")
      .set(auth(managerB))
      .send({ storeId: storeBId, bizDate: todayB });
    expect(lockToday.status).toBe(201);
    expect((await backfill(todayOrder.id, managerB, "TODAY-LOCKED")).status).toBe(409);
    expect((await backfill(cross.id, managerB, "CROSS-OK-001")).status).toBe(200);

    // 锁定该跨日单的归属日 → 再补录 409
    const lockCrossDay = await request(app)
      .post("/api/v1/settlements/lock")
      .set(auth(managerB))
      .send({ storeId: storeBId, bizDate: crossBizDate });
    expect(lockCrossDay.status).toBe(201);
    expect((await backfill(cross.id, managerB, "CROSS-LOCKED")).status).toBe(409);
  });
});
