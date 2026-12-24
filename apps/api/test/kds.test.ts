/**
 * 集成测试：KDS 后厨工单（状态筛选 / 快照消费 / 接单流转 / 数据范围）。
 * 跑在真实 PostgreSQL 测试库（restaurant_test）上。
 */
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { ROLE_CODES } from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
let superToken = "";
let hqId = "";
let storeAId = "";
let storeBId = "";
let storeGoodsAId = "";
let goodsAId = "";

function auth(token: string) { return { Authorization: `Bearer ${token}` }; }
async function login(employeeNo: string, password: string): Promise<string> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200) throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data.accessToken as string;
}

beforeAll(async () => {
  await pool.query(
    "TRUNCATE TABLE order_items, orders, store_goods, goods_scope, goods, categories, stores, org_closure, org_units, refresh_tokens, employees RESTART IDENTITY CASCADE",
  );
  const hq = await seedHq();
  hqId = hq.id;
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [seeded.employeeNo]);
  superToken = await login(seeded.employeeNo, SUPER_PASSWORD);

  async function newStore(code: string, name: string): Promise<string> {
    const unit = await request(app).post("/api/v1/store/org-units").set(auth(superToken))
      .send({ code, name, type: "STORE", parentId: hqId });
    expect(unit.status).toBe(201);
    const store = await request(app).post("/api/v1/store/stores").set(auth(superToken))
      .send({ orgUnitId: unit.body.data.id });
    expect(store.status).toBe(201);
    return store.body.data.id as string;
  }
  storeAId = await newStore("KDS_STORE_A", "KDS测试A店");
  storeBId = await newStore("KDS_STORE_B", "KDS测试B店");

  const g = await request(app).post("/api/v1/store/goods").set(auth(superToken)).send({
    code: "KDS_DISH", name: "后厨测试菜", pricingType: "FIXED", unit: "份",
    guidePrice: 30, minPrice: 25, maxPrice: 35,
  });
  expect(g.status).toBe(201);
  goodsAId = g.body.data.id as string;
  const sg = await request(app).post(`/api/v1/store/stores/${storeAId}/goods`).set(auth(superToken))
    .send({ goodsId: goodsAId, price: 30 });
  expect(sg.status).toBe(201);
  storeGoodsAId = sg.body.data.id as string;
});

async function newPaidOrder(): Promise<string> {
  const created = await request(app).post("/api/v1/orders").set(auth(superToken)).send({
    storeId: storeAId, tableNo: "K01",
    items: [{ storeGoodsId: storeGoodsAId, quantity: 1, remark: "少辣" }],
  });
  expect(created.status).toBe(201);
  const id = created.body.data.id as string;
  const paid = await request(app).post(`/api/v1/orders/${id}/pay`).set(auth(superToken)).send({
    paymentMethod: "CASH", receivedAmount: 1000,
  });
  expect(paid.status).toBe(200);
  return id;
}

describe("KDS：工单队列", () => {
  /** 切换门店出单时机（KDS 取数口径随之变化），返回恢复函数 */
  async function setTiming(timing: "ON_ORDER" | "ON_PAY"): Promise<() => Promise<void>> {
    const res = await request(app)
      .patch(`/api/v1/store/stores/${storeAId}`)
      .set(auth(superToken))
      .send({ kitchenPrintTiming: timing });
    expect(res.status).toBe(200);
    return async () => {
      await request(app)
        .patch(`/api/v1/store/stores/${storeAId}`)
        .set(auth(superToken))
        .send({ kitchenPrintTiming: "ON_ORDER" });
    };
  }

  it("收款后出后厨单门店（ON_PAY）：未收款单不上屏，只回 PAID / PREPARING", async () => {
    const restore = await setTiming("ON_PAY");
    try {
      const paid = await newPaidOrder();
      const created = await request(app).post("/api/v1/orders").set(auth(superToken)).send({
        storeId: storeAId, items: [{ storeGoodsId: storeGoodsAId, quantity: 1 }],
      });
      expect(created.status).toBe(201);

      const res = await request(app).get(`/api/v1/kds/tickets?storeId=${storeAId}`).set(auth(superToken));
      expect(res.status).toBe(200);
      const ids = (res.body.data as Array<{ id: string }>).map((o) => o.id);
      expect(ids).toContain(paid);
      expect(ids).not.toContain(created.body.data.id);
      for (const o of res.body.data) expect(["PAID", "PREPARING"]).toContain(o.status);
    } finally {
      await restore();
    }
  });

  it("落单即出后厨单门店（ON_ORDER）：顾客下单未收款也立刻上屏（纸单与屏幕同步）", async () => {
    const restore = await setTiming("ON_ORDER");
    try {
      const created = await request(app).post("/api/v1/orders").set(auth(superToken)).send({
        storeId: storeAId, tableNo: "K02", items: [{ storeGoodsId: storeGoodsAId, quantity: 2 }],
      });
      expect(created.status).toBe(201);
      const orderId = created.body.data.id as string;

      const res = await request(app).get(`/api/v1/kds/tickets?storeId=${storeAId}`).set(auth(superToken));
      expect(res.status).toBe(200);
      const ticket = (res.body.data as Array<{ id: string; status: string; items: Array<{ quantity: number }> }>)
        .find((o) => o.id === orderId);
      // 后厨已经在做这张单，屏幕必须能看到（含菜品快照），否则等于瞎做
      expect(ticket).toBeTruthy();
      expect(ticket!.status).toBe("CREATED");
      expect(ticket!.items[0]!.quantity).toBe(2);

      // 收款后状态变 PAID，仍在队列里（同一个工单不重复上屏）
      const paid = await request(app).post(`/api/v1/orders/${orderId}/pay`).set(auth(superToken)).send({
        paymentMethod: "CASH", receivedAmount: 100,
      });
      expect(paid.status).toBe(200);
      const after = await request(app).get(`/api/v1/kds/tickets?storeId=${storeAId}`).set(auth(superToken));
      const rows = (after.body.data as Array<{ id: string }>).filter((o) => o.id === orderId);
      expect(rows).toHaveLength(1);
    } finally {
      await restore();
    }
  });

  it("工单读订单行快照：改名改价后仍显示下单时的菜名与单价", async () => {
    const id = await newPaidOrder();
    await request(app).patch(`/api/v1/store/goods/${goodsAId}`).set(auth(superToken)).send({ name: "改名后的菜" });
    await request(app).patch(`/api/v1/store/stores/${storeAId}/goods/${storeGoodsAId}`).set(auth(superToken)).send({ price: 33 });

    const res = await request(app).get(`/api/v1/kds/tickets?storeId=${storeAId}`).set(auth(superToken));
    const ticket = (res.body.data as Array<{ id: string; items: Array<{ goodsName: string; unitPrice: number }> }>).find((o) => o.id === id);
    expect(ticket?.items[0]).toMatchObject({ goodsName: "后厨测试菜", unitPrice: 30 });
  });

  it("接单写入 preparingAt，出餐完成后从队列消失", async () => {
    const id = await newPaidOrder();
    const preparing = await request(app).patch(`/api/v1/orders/${id}/status`).set(auth(superToken)).send({ status: "PREPARING" });
    expect(preparing.status).toBe(200);
    expect(preparing.body.data.status).toBe("PREPARING");
    expect(preparing.body.data.preparingAt).toBeTruthy();

    const inQueue = await request(app).get(`/api/v1/kds/tickets?storeId=${storeAId}`).set(auth(superToken));
    expect((inQueue.body.data as Array<{ id: string }>).map((o) => o.id)).toContain(id);

    const completed = await request(app).patch(`/api/v1/orders/${id}/status`).set(auth(superToken)).send({ status: "COMPLETED" });
    expect(completed.status).toBe(200);
    const after = await request(app).get(`/api/v1/kds/tickets?storeId=${storeAId}`).set(auth(superToken));
    expect((after.body.data as Array<{ id: string }>).map((o) => o.id)).not.toContain(id);
  });

  it("非法跳变仍被守卫：PREPARING 不能直接取消，CREATED 不能直接完成", async () => {
    const id = await newPaidOrder();
    await request(app).patch(`/api/v1/orders/${id}/status`).set(auth(superToken)).send({ status: "PREPARING" });
    const cancel = await request(app).patch(`/api/v1/orders/${id}/status`).set(auth(superToken)).send({ status: "CANCELLED" });
    expect(cancel.status).toBe(409);

    const created = await request(app).post("/api/v1/orders").set(auth(superToken)).send({
      storeId: storeAId, items: [{ storeGoodsId: storeGoodsAId, quantity: 1 }],
    });
    const jump = await request(app).patch(`/api/v1/orders/${created.body.data.id}/status`).set(auth(superToken)).send({ status: "COMPLETED" });
    expect(jump.status).toBe(409);
  });
});

describe("KDS：数据范围与鉴权", () => {
  it("未登录访问工单 → 401", async () => {
    const res = await request(app).get(`/api/v1/kds/tickets?storeId=${storeAId}`);
    expect(res.status).toBe(401);
  });

  it("门店员工越店查看工单 → 403；本店可查看", async () => {
    const phone = `137${String(Date.now()).slice(-8)}`;
    const created = await request(app).post("/api/v1/employees").set(auth(superToken)).send({
      name: "KDS后厨", phone, roles: [ROLE_CODES.HEAD_CHEF], storeId: storeAId,
      hireDate: "2026-01-01", monthlySalary: 7000, initialPassword: "Chef@123456",
    });
    expect(created.status).toBe(201);
    const employeeNo = created.body.data.employeeNo as string;
    const first = await login(employeeNo, "Chef@123456");
    const changed = await request(app).post("/api/v1/auth/change-password").set(auth(first))
      .send({ oldPassword: "Chef@123456", newPassword: "NewChef@123" });
    expect(changed.status).toBe(200);
    const chef = await login(employeeNo, "NewChef@123");

    const own = await request(app).get(`/api/v1/kds/tickets?storeId=${storeAId}`).set(auth(chef));
    expect(own.status).toBe(200);
    const cross = await request(app).get(`/api/v1/kds/tickets?storeId=${storeBId}`).set(auth(chef));
    expect(cross.status).toBe(403);
  });

  it("普通员工（STAFF）也能看本店 KDS：KDS 信息可公开，全员授予 KDS_ACCESS", async () => {
    const phone = `136${String(Date.now()).slice(-8)}`;
    const created = await request(app).post("/api/v1/employees").set(auth(superToken)).send({
      name: "KDS服务员", phone, roles: [ROLE_CODES.STAFF], storeId: storeAId,
      hireDate: "2026-01-01", monthlySalary: 5000, initialPassword: "Staff@123456",
    });
    expect(created.status).toBe(201);
    const employeeNo = created.body.data.employeeNo as string;
    const first = await login(employeeNo, "Staff@123456");
    await request(app).post("/api/v1/auth/change-password").set(auth(first))
      .send({ oldPassword: "Staff@123456", newPassword: "NewStaff@123" });
    const staff = await login(employeeNo, "NewStaff@123");

    // 本店可见（功能权限 KDS_ACCESS 全员授予 + 数据范围命中本店）
    const own = await request(app).get(`/api/v1/kds/tickets?storeId=${storeAId}`).set(auth(staff));
    expect(own.status).toBe(200);
    // 越店仍被 403：数据范围兜底不因权限放开而失效
    const cross = await request(app).get(`/api/v1/kds/tickets?storeId=${storeBId}`).set(auth(staff));
    expect(cross.status).toBe(403);
  });

  it("超管可通过链接参数看任意门店 KDS（跨店数据范围）", async () => {
    const resA = await request(app).get(`/api/v1/kds/tickets?storeId=${storeAId}`).set(auth(superToken));
    const resB = await request(app).get(`/api/v1/kds/tickets?storeId=${storeBId}`).set(auth(superToken));
    expect(resA.status).toBe(200);
    expect(resB.status).toBe(200);
  });
});

describe("KDS：大屏展示配置（门店级）", () => {
  const DEFAULTS = { autoRotate: true, rotateSeconds: 5, rotateOrder: "FIFO", showWaitTime: true };
  const DEFAULT_PATCH = {
    kdsAutoRotate: true,
    kdsRotateSeconds: 5,
    kdsRotateOrder: "FIFO",
    kdsShowWaitTime: true,
  };

  async function resetConfig(): Promise<void> {
    const res = await request(app)
      .patch(`/api/v1/store/stores/${storeAId}`)
      .set(auth(superToken))
      .send(DEFAULT_PATCH);
    expect(res.status).toBe(200);
  }

  it("默认配置：自动轮换 / 5 秒 / 先到先做 / 显示等待时长，商店输出也带出四个字段", async () => {
    await resetConfig();
    const res = await request(app).get(`/api/v1/kds/config?storeId=${storeAId}`).set(auth(superToken));
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual(DEFAULTS);

    const store = await request(app).get(`/api/v1/store/stores/${storeAId}`).set(auth(superToken));
    expect(store.status).toBe(200);
    expect(store.body.data).toMatchObject({
      kdsAutoRotate: true,
      kdsRotateSeconds: 5,
      kdsRotateOrder: "FIFO",
      kdsShowWaitTime: true,
    });
  });

  it("保存后立即生效：秒数 / 顺序 / 开关都可改，读回一致", async () => {
    try {
      const patch = await request(app)
        .patch(`/api/v1/store/stores/${storeAId}`)
        .set(auth(superToken))
        .send({ kdsAutoRotate: false, kdsRotateSeconds: 8, kdsRotateOrder: "TABLE", kdsShowWaitTime: false });
      expect(patch.status).toBe(200);
      expect(patch.body.data).toMatchObject({
        kdsAutoRotate: false,
        kdsRotateSeconds: 8,
        kdsRotateOrder: "TABLE",
        kdsShowWaitTime: false,
      });

      const res = await request(app).get(`/api/v1/kds/config?storeId=${storeAId}`).set(auth(superToken));
      expect(res.body.data).toEqual({ autoRotate: false, rotateSeconds: 8, rotateOrder: "TABLE", showWaitTime: false });

      // 另一家门店不受影响（配置是门店级，不是全局）
      const other = await request(app).get(`/api/v1/kds/config?storeId=${storeBId}`).set(auth(superToken));
      expect(other.body.data).toEqual(DEFAULTS);
    } finally {
      await resetConfig();
    }
  });

  it("参数校验：秒数越界（1 / 31）或非整数、非法顺序均 400", async () => {
    for (const body of [
      { kdsRotateSeconds: 1 },
      { kdsRotateSeconds: 31 },
      { kdsRotateSeconds: 4.5 },
      { kdsRotateOrder: "RANDOM" },
    ]) {
      const res = await request(app)
        .patch(`/api/v1/store/stores/${storeAId}`)
        .set(auth(superToken))
        .send(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    const after = await request(app).get(`/api/v1/kds/config?storeId=${storeAId}`).set(auth(superToken));
    expect(after.body.data).toEqual(DEFAULTS);
  });

  it("权限：普通后厨（HEAD_CHEF）能读本店配置但不能改；越店读配置 403", async () => {
    const phone = `135${String(Date.now()).slice(-8)}`;
    const created = await request(app).post("/api/v1/employees").set(auth(superToken)).send({
      name: "KDS配置测试", phone, roles: [ROLE_CODES.HEAD_CHEF], storeId: storeAId,
      hireDate: "2026-01-01", monthlySalary: 7000, initialPassword: "Chef@123456",
    });
    expect(created.status).toBe(201);
    const employeeNo = created.body.data.employeeNo as string;
    const first = await login(employeeNo, "Chef@123456");
    await request(app).post("/api/v1/auth/change-password").set(auth(first))
      .send({ oldPassword: "Chef@123456", newPassword: "Chef@New1234" });
    const chef = await login(employeeNo, "Chef@New1234");

    const read = await request(app).get(`/api/v1/kds/config?storeId=${storeAId}`).set(auth(chef));
    expect(read.status).toBe(200);
    expect(read.body.data).toEqual(DEFAULTS);

    const write = await request(app)
      .patch(`/api/v1/store/stores/${storeAId}`)
      .set(auth(chef))
      .send({ kdsRotateSeconds: 8 });
    expect(write.status).toBe(403);

    const cross = await request(app).get(`/api/v1/kds/config?storeId=${storeBId}`).set(auth(chef));
    expect(cross.status).toBe(403);
  });

  it("未登录读配置 401；缺 storeId 400", async () => {
    const anon = await request(app).get(`/api/v1/kds/config?storeId=${storeAId}`);
    expect(anon.status).toBe(401);
    const missing = await request(app).get("/api/v1/kds/config").set(auth(superToken));
    expect(missing.status).toBe(400);
  });
});

describe("KDS：App 内嵌看板免登录换票", () => {
  function decodeJwt(token: string): Record<string, unknown> {
    return JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString("utf8")) as Record<
      string,
      unknown
    >;
  }

  async function issueTicket(storeId = storeAId, token = superToken) {
    return request(app)
      .post("/api/v1/kds/embed-ticket")
      .set(auth(token))
      .send({ storeId });
  }

  async function exchange(ticket: string) {
    return request(app).post("/api/v1/kds/embed-session").send({ ticket });
  }

  it("签发票据 → 公开兑换只读看板令牌 → 只能读本店 KDS", async () => {
    const issued = await issueTicket();
    expect(issued.status).toBe(200);
    expect(issued.body.data.storeId).toBe(storeAId);
    expect(issued.body.data.entryPath).toMatch(/^\/kds\/entry\?ticket=/);
    expect(typeof issued.body.data.ticket).toBe("string");

    const exchanged = await exchange(issued.body.data.ticket as string);
    expect(exchanged.status).toBe(200);
    const session = exchanged.body.data as {
      token: string;
      storeId: string;
      storeName: string;
      expiresAt: string;
    };
    expect(session.storeId).toBe(storeAId);
    expect(session.storeName).toBe("KDS测试A店");
    const claims = decodeJwt(session.token);
    expect(claims.typ).toBe("kds_embed");
    expect(claims.storeId).toBe(storeAId);

    const tickets = await request(app)
      .get(`/api/v1/kds/tickets?storeId=${storeAId}`)
      .set(auth(session.token));
    expect(tickets.status).toBe(200);
    expect(Array.isArray(tickets.body.data)).toBe(true);

    const config = await request(app)
      .get(`/api/v1/kds/config?storeId=${storeAId}`)
      .set(auth(session.token));
    expect(config.status).toBe(200);
    expect(config.body.data).toHaveProperty("rotateSeconds");

    // 锁定门店：即便签票人是超管，内嵌令牌也不能读其他门店
    const other = await request(app)
      .get(`/api/v1/kds/tickets?storeId=${storeBId}`)
      .set(auth(session.token));
    expect(other.status).toBe(403);

    // 令牌隔离：看板令牌不能调用员工/管理端接口
    const me = await request(app).get("/api/v1/auth/me").set(auth(session.token));
    expect(me.status).toBe(401);
  });

  it("换票一次性：重复兑换、伪造、缺票均拒绝", async () => {
    const issued = await issueTicket();
    expect(issued.status).toBe(200);
    const first = await exchange(issued.body.data.ticket as string);
    expect(first.status).toBe(200);

    const replay = await exchange(issued.body.data.ticket as string);
    expect(replay.status).toBe(401);

    const forged = await exchange("not-a-real-ticket");
    expect(forged.status).toBe(401);

    const missing = await request(app).post("/api/v1/kds/embed-session").send({});
    expect(missing.status).toBe(400);
  });

  it("签票要求员工登录与 KDS 权限；越权门店拒绝", async () => {
    const anonymous = await request(app)
      .post("/api/v1/kds/embed-ticket")
      .send({ storeId: storeAId });
    expect(anonymous.status).toBe(401);

    // 门店员工只能为本店签票（getAuthState/数据范围兜底）
    const created = await request(app)
      .post("/api/v1/employees")
      .set(auth(superToken))
      .send({
        name: "KDS门店员工",
        phone: `136${String(Date.now()).slice(-8)}`,
        roles: [ROLE_CODES.STAFF],
        storeId: storeAId,
        hireDate: "2026-01-01",
        monthlySalary: 5000,
        initialPassword: "Init@123456",
      });
    expect(created.status).toBe(201);
    const employeeNo = created.body.data.employeeNo as string;
    const firstLogin = await login(employeeNo, "Init@123456");
    await request(app)
      .post("/api/v1/auth/change-password")
      .set(auth(firstLogin))
      .send({ oldPassword: "Init@123456", newPassword: "Active@123456" });
    const staffToken = await login(employeeNo, "Active@123456");

    const own = await issueTicket(storeAId, staffToken);
    expect(own.status).toBe(200);

    const cross = await issueTicket(storeBId, staffToken);
    expect(cross.status).toBe(403);
  });
});
