/**
 * 集成测试：桌台出餐闭环（下单→出餐中→逐菜上齐→已上齐→加菜自动回出餐中）+ KDS 同步。
 * 跑在真实 PostgreSQL 测试库（restaurant_test）上。
 */
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { ROLE_CODES, type RoleCode } from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
let superToken = "";
let hqId = "";
let storeAId = "";
let storeBId = "";
let goods1Id = "";
let goods2Id = "";
let seq = 0;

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
  const phone = `138${String(Date.now()).slice(-6)}${String(seq).padStart(2, "0")}`;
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

let staffA = "";
let staffB = "";
let finance = "";

async function newTable(storeId: string, name: string): Promise<string> {
  const res = await request(app)
    .post(`/api/v1/store/stores/${storeId}/tables`)
    .set(auth(superToken))
    .send({ name, zone: "大厅", capacity: 4 });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}

async function openTable(tableId: string, token = staffA): Promise<string> {
  const res = await request(app)
    .post("/api/v1/table-sessions")
    .set(auth(token))
    .send({ tableId, partySize: 2 });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}

async function orderFor(
  sessionId: string,
  items: Array<{ storeGoodsId: string; quantity: number }>,
  token = staffA,
  hold?: boolean,
) {
  const res = await request(app)
    .post("/api/v1/orders")
    .set(auth(token))
    .send({
      storeId: storeAId,
      dineType: "DINE_IN",
      tableSessionId: sessionId,
      ...(hold === undefined ? {} : { hold }),
      items,
    });
  expect(res.status).toBe(201);
  return res.body.data as {
    id: string;
    holdAt?: string | null;
    calledAt?: string | null;
    items: Array<{ id: string; servedAt?: string | null }>;
  };
}

async function serve(sessionId: string, itemIds: string[], served = true, token = staffA) {
  return request(app)
    .patch(`/api/v1/table-sessions/${sessionId}/served-items`)
    .set(auth(token))
    .send({ itemIds, served });
}

async function kdsTickets(): Promise<Array<{ id: string; items: Array<{ id: string; servedAt?: string | null }> }>> {
  const res = await request(app).get(`/api/v1/kds/tickets?storeId=${storeAId}`).set(auth(staffA));
  expect(res.status).toBe(200);
  return res.body.data;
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
  storeAId = await newStore("SV_STORE_A", "上菜测试A店");
  storeBId = await newStore("SV_STORE_B", "上菜测试B店");
  staffA = await newActiveEmployee("上菜员工A", ROLE_CODES.STAFF, storeAId);
  staffB = await newActiveEmployee("上菜员工B", ROLE_CODES.STAFF, storeBId);
  finance = await newActiveEmployee("上菜财务", ROLE_CODES.FINANCE);

  const g1 = await request(app)
    .post("/api/v1/store/goods")
    .set(auth(superToken))
    .send({ code: "SV_G1", name: "上菜测试菜一", pricingType: "FIXED", unit: "份", guidePrice: 30, minPrice: 25, maxPrice: 35 });
  expect(g1.status).toBe(201);
  const sg1 = await request(app)
    .post(`/api/v1/store/stores/${storeAId}/goods`)
    .set(auth(superToken))
    .send({ goodsId: g1.body.data.id, price: 30 });
  goods1Id = sg1.body.data.id as string;

  const g2 = await request(app)
    .post("/api/v1/store/goods")
    .set(auth(superToken))
    .send({ code: "SV_G2", name: "上菜测试菜二", pricingType: "FIXED", unit: "份", guidePrice: 18, minPrice: 15, maxPrice: 20 });
  expect(g2.status).toBe(201);
  const sg2 = await request(app)
    .post(`/api/v1/store/stores/${storeAId}/goods`)
    .set(auth(superToken))
    .send({ goodsId: g2.body.data.id, price: 18 });
  goods2Id = sg2.body.data.id as string;
});

describe("桌台出餐闭环", () => {
  it("下单即出餐中；逐菜已上保留在 KDS 不隐藏；全部上齐下屏；加菜自动回出餐中", async () => {
    const tableId = await newTable(storeAId, "S01");
    const sessionId = await openTable(tableId);

    const empty = await request(app).get(`/api/v1/table-sessions/${sessionId}`).set(auth(staffA));
    expect(empty.status).toBe(200);
    expect(empty.body.data.serving).toEqual({ state: "NONE", total: 0, served: 0, pending: 0 });

    const order1 = await orderFor(sessionId, [
      { storeGoodsId: goods1Id, quantity: 1 },
      { storeGoodsId: goods2Id, quantity: 1 },
    ]);
    const ordered = await request(app).get(`/api/v1/table-sessions/${sessionId}`).set(auth(staffA));
    expect(ordered.body.data.serving).toEqual({ state: "SERVING", total: 2, served: 0, pending: 2 });
    // 列表也要带派生进度（桌卡用）
    const list = await request(app)
      .get(`/api/v1/table-sessions?storeId=${storeAId}`)
      .set(auth(staffA));
    const row = (list.body.data as Array<{ id: string; serving: unknown }>).find((s) => s.id === sessionId);
    expect(row?.serving).toEqual({ state: "SERVING", total: 2, served: 0, pending: 2 });

    // 1) 逐菜勾选第一道
    const first = await serve(sessionId, [order1.items[0]!.id]);
    expect(first.status).toBe(200);
    expect(first.body.data.serving).toEqual({ state: "SERVING", total: 2, served: 1, pending: 1 });
    const servedItem = first.body.data.orders[0].items.find((i: { id: string }) => i.id === order1.items[0]!.id);
    expect(servedItem.servedAt).toBeTruthy();
    expect(servedItem.servedByName).toBe("上菜员工A");

    // KDS：该单仍有未上菜 -> 两张菜都返回，已上的不隐藏（带 servedAt，由大屏置灰划线）
    const kds1 = await kdsTickets();
    const t1 = kds1.find((t) => t.id === order1.id);
    expect(t1).toBeTruthy();
    expect(t1!.items).toHaveLength(2);
    expect(t1!.items.find((i) => i.id === order1.items[0]!.id)?.servedAt).toBeTruthy();
    expect(t1!.items.find((i) => i.id === order1.items[1]!.id)?.servedAt).toBeNull();

    // 2) 并发加菜：客户端只提交旧视图里的 itemIds，新加的单绝不会被误标已上
    const order2 = await orderFor(sessionId, [{ storeGoodsId: goods1Id, quantity: 1 }]);
    const staleServe = await serve(sessionId, [order1.items[1]!.id]);
    expect(staleServe.status).toBe(200);
    // order1 全上齐 + order2 新菜未上 -> 仍出餐中
    expect(staleServe.body.data.serving).toEqual({ state: "SERVING", total: 3, served: 2, pending: 1 });

    const kds2 = await kdsTickets();
    expect(kds2.map((t) => t.id)).not.toContain(order1.id); // 整单上齐的旧单不占屏
    const addOn = kds2.find((t) => t.id === order2.id);
    expect(addOn?.items[0]?.servedAt ?? null).toBeNull();

    // 3) 上最后一道 -> 已上齐，整桌从 KDS 消失
    const last = await serve(sessionId, [order2.items[0]!.id]);
    expect(last.status).toBe(200);
    expect(last.body.data.serving).toEqual({ state: "SERVED", total: 3, served: 3, pending: 0 });
    const kds3 = await kdsTickets();
    expect(kds3.map((t) => t.id)).not.toContain(order2.id);

    // 4) 撤销已上 -> 自动回出餐中，KDS 重新出现该单（已上/未上都返回）
    const undo = await serve(sessionId, [order1.items[0]!.id], false);
    expect(undo.status).toBe(200);
    expect(undo.body.data.serving).toEqual({ state: "SERVING", total: 3, served: 2, pending: 1 });
    const kds4 = await kdsTickets();
    const reopened = kds4.find((t) => t.id === order1.id);
    expect(reopened).toBeTruthy();
    expect(reopened!.items).toHaveLength(2);
    expect(reopened!.items.find((i) => i.id === order1.items[0]!.id)?.servedAt).toBeNull();

    // 5) 再全部上齐后，新加单自动回到出餐中；取消该单后自动回已上齐（派生不残留）
    await serve(sessionId, [order1.items[0]!.id]);
    const servedAgain = await request(app).get(`/api/v1/table-sessions/${sessionId}`).set(auth(staffA));
    expect(servedAgain.body.data.serving.state).toBe("SERVED");

    const order3 = await orderFor(sessionId, [{ storeGoodsId: goods2Id, quantity: 1 }]);
    const afterAdd = await request(app).get(`/api/v1/table-sessions/${sessionId}`).set(auth(staffA));
    expect(afterAdd.body.data.serving).toEqual({ state: "SERVING", total: 4, served: 3, pending: 1 });

    const cancelled = await request(app)
      .patch(`/api/v1/orders/${order3.id}/status`)
      .set(auth(staffA))
      .send({ status: "CANCELLED", reason: "客人临时不要了" });
    expect(cancelled.status).toBe(200);
    const afterCancel = await request(app).get(`/api/v1/table-sessions/${sessionId}`).set(auth(staffA));
    expect(afterCancel.body.data.serving).toEqual({ state: "SERVED", total: 3, served: 3, pending: 0 });
  });

  it("整桌等叫时 serving 为 HELD；叫起恢复出餐中；混合等叫单仍按出餐中", async () => {
    const tableId = await newTable(storeAId, "S06");
    const sessionId = await openTable(tableId);
    const order1 = await orderFor(sessionId, [
      { storeGoodsId: goods1Id, quantity: 1 },
      { storeGoodsId: goods2Id, quantity: 1 },
    ]);

    const hold = (held: boolean) =>
      request(app)
        .patch(`/api/v1/table-sessions/${sessionId}/kitchen-hold`)
        .set(auth(staffA))
        .send({ held });

    const held = await hold(true);
    expect(held.status).toBe(200);
    expect(held.body.data.serving).toEqual({ state: "HELD", total: 2, served: 0, pending: 2 });

    const list = await request(app)
      .get(`/api/v1/table-sessions?storeId=${storeAId}`)
      .set(auth(staffA));
    const row = (list.body.data as Array<{ id: string; serving: unknown }>).find(
      (s) => s.id === sessionId,
    );
    expect(row?.serving).toEqual({ state: "HELD", total: 2, served: 0, pending: 2 });

    // 等叫期间 KDS 仍能看到该桌菜品（带等叫态，由大屏置灰并展示）
    const kdsHeld = await kdsTickets();
    const heldTicket = kdsHeld.find((t) => t.id === order1.id);
    expect(heldTicket?.items).toHaveLength(2);

    // 等叫且未叫起时不能标记上菜（App 置灰 + 接口兜底 409），桌台保持等叫
    const blocked = await serve(sessionId, [order1.items[0]!.id]);
    expect(blocked.status).toBe(409);
    expect(blocked.body.message).toContain("叫起");
    const stillHeld = await request(app).get(`/api/v1/table-sessions/${sessionId}`).set(auth(staffA));
    expect(stillHeld.body.data.serving).toEqual({ state: "HELD", total: 2, served: 0, pending: 2 });

    // 叫起后才允许上菜，桌台转为出餐中
    const called = await hold(false);
    expect(called.body.data.serving).toEqual({ state: "SERVING", total: 2, served: 0, pending: 2 });
    const oneServed = await serve(sessionId, [order1.items[0]!.id]);
    expect(oneServed.status).toBe(200);
    expect(oneServed.body.data.serving).toEqual({ state: "SERVING", total: 2, served: 1, pending: 1 });

    // 叫起后又加一张显式等叫单：仍有非等叫待上菜（order1 第 2 道）→ 整桌是出餐中
    const addHeld = await request(app)
      .post("/api/v1/orders")
      .set(auth(staffA))
      .send({
        storeId: storeAId,
        dineType: "DINE_IN",
        tableSessionId: sessionId,
        hold: true,
        items: [{ storeGoodsId: goods1Id, quantity: 1 }],
      });
    expect(addHeld.status).toBe(201);
    const mixed = await request(app).get(`/api/v1/table-sessions/${sessionId}`).set(auth(staffA));
    expect(mixed.body.data.serving).toEqual({ state: "SERVING", total: 3, served: 1, pending: 2 });

    // 非等叫那道也上齐后，只剩等叫待上菜 → 回到 HELD
    const activeDone = await serve(sessionId, [order1.items[1]!.id]);
    expect(activeDone.body.data.serving).toEqual({ state: "HELD", total: 3, served: 2, pending: 1 });

    // 再叫起 → 最后一道恢复出餐中
    const calledAgain = await hold(false);
    expect(calledAgain.body.data.serving).toEqual({ state: "SERVING", total: 3, served: 2, pending: 1 });
  });

  it("等叫期间新单默认继承；显式 hold=false 可让本轮立即制作", async () => {
    const tableId = await newTable(storeAId, "S07");
    const sessionId = await openTable(tableId);

    const held = await orderFor(sessionId, [{ storeGoodsId: goods1Id, quantity: 1 }], staffA, true);
    expect(held.holdAt).toBeTruthy();
    expect(held.calledAt ?? null).toBeNull();

    // 未传 hold：沿用桌面等叫
    const inherited = await orderFor(sessionId, [{ storeGoodsId: goods2Id, quantity: 1 }]);
    expect(inherited.holdAt).toBeTruthy();
    let detail = await request(app).get(`/api/v1/table-sessions/${sessionId}`).set(auth(staffA));
    expect(detail.body.data.serving).toEqual({ state: "HELD", total: 2, served: 0, pending: 2 });

    // 显式 false：本轮立即制作，桌台从纯等叫变为出餐中（等叫菜品仍在 KDS 置灰）
    const now = await orderFor(sessionId, [{ storeGoodsId: goods1Id, quantity: 1 }], staffA, false);
    expect(now.holdAt ?? null).toBeNull();
    detail = await request(app).get(`/api/v1/table-sessions/${sessionId}`).set(auth(staffA));
    expect(detail.body.data.serving).toEqual({ state: "SERVING", total: 3, served: 0, pending: 3 });
  });

  it("校验与权限：财务/跨店 403；他桌菜品整体拒绝；空列表 400", async () => {
    const tableId = await newTable(storeAId, "S02");
    const sessionId = await openTable(tableId);
    const order = await orderFor(sessionId, [{ storeGoodsId: goods1Id, quantity: 1 }]);

    const byFinance = await serve(sessionId, [order.items[0]!.id], true, finance);
    expect(byFinance.status).toBe(403);
    const byOtherStore = await serve(sessionId, [order.items[0]!.id], true, staffB);
    expect(byOtherStore.status).toBe(403);

    const table2 = await newTable(storeAId, "S03");
    const session2 = await openTable(table2);
    const order2 = await orderFor(session2, [{ storeGoodsId: goods1Id, quantity: 1 }]);
    const mixed = await serve(sessionId, [order.items[0]!.id, order2.items[0]!.id]);
    expect(mixed.status).toBe(400);
    // 整体拒绝：一条都不能被误写
    const check = await request(app).get(`/api/v1/table-sessions/${sessionId}`).set(auth(staffA));
    expect(check.body.data.serving.served).toBe(0);

    const empty = await serve(sessionId, []);
    expect(empty.status).toBe(400);
  });

  it("换桌同步订单桌号（菜随桌走，KDS 不再挂旧桌号）", async () => {
    const from = await newTable(storeAId, "S04");
    const to = await newTable(storeAId, "S05");
    const sessionId = await openTable(from);
    await orderFor(sessionId, [{ storeGoodsId: goods1Id, quantity: 1 }]);

    const moved = await request(app)
      .patch(`/api/v1/table-sessions/${sessionId}`)
      .set(auth(staffA))
      .send({ tableId: to });
    expect(moved.status).toBe(200);
    expect(moved.body.data.orders[0].tableNo).toBe("S05");
  });

  it("顾客自助起菜：直接释放本桌等叫并同步 App/KDS；幂等且不串桌", async () => {
    const enabled = await request(app)
      .patch(`/api/v1/store/stores/${storeAId}/consumer-settings`)
      .set(auth(superToken))
      .send({ orderingEnabled: true });
    expect(enabled.status).toBe(200);

    const tableId = await newTable(storeAId, "S08");
    const sessionId = await openTable(tableId);
    const heldOrder = await orderFor(
      sessionId,
      [{ storeGoodsId: goods1Id, quantity: 1 }],
      staffA,
      true,
    );
    expect(heldOrder.holdAt).toBeTruthy();
    expect(heldOrder.calledAt ?? null).toBeNull();

    const qr = await request(app)
      .get(`/api/v1/table-sessions/qr/${storeAId}/tables/${tableId}`)
      .set(auth(superToken));
    expect(qr.status).toBe(200);
    const resolved = await request(app).post("/api/v1/consumer/qr/resolve").send({
      storeId: storeAId,
      tableId,
      signature: qr.body.data.signature as string,
      partySize: 2,
    });
    expect(resolved.status).toBe(200);
    const guestToken = resolved.body.data.guestToken as string;

    const before = await request(app).get("/api/v1/consumer/session").set(auth(guestToken));
    expect(before.status).toBe(200);
    expect(before.body.data.orders[0]).toMatchObject({
      orderId: heldOrder.id,
      holdAt: heldOrder.holdAt,
      calledAt: null,
    });

    const called = await request(app)
      .post("/api/v1/consumer/session/call-up")
      .set(auth(guestToken));
    expect(called.status).toBe(200);
    const calledOrder = called.body.data.orders.find(
      (order: { orderId: string }) => order.orderId === heldOrder.id,
    );
    expect(calledOrder.calledAt).toBeTruthy();
    expect(calledOrder.holdAt).toBe(heldOrder.holdAt);

    // App 现场桌台详情同步为出餐中
    const staffDetail = await request(app).get(`/api/v1/table-sessions/${sessionId}`).set(auth(staffA));
    expect(staffDetail.status).toBe(200);
    expect(staffDetail.body.data.serving.state).toBe("SERVING");

    // KDS 工单同步带 calledAt（大屏不再按等叫置灰）
    const tickets = await kdsTickets();
    const ticket = tickets.find((t) => t.id === heldOrder.id) as
      | { calledAt?: string | null; holdAt?: string | null }
      | undefined;
    expect(ticket?.holdAt).toBe(heldOrder.holdAt);
    expect(ticket?.calledAt).toBe(calledOrder.calledAt);

    // 幂等：再次起菜不覆盖原 calledAt；员工令牌不可调用顾客自助接口
    const again = await request(app)
      .post("/api/v1/consumer/session/call-up")
      .set(auth(guestToken));
    expect(again.status).toBe(200);
    expect(
      again.body.data.orders.find(
        (order: { orderId: string }) => order.orderId === heldOrder.id,
      ).calledAt,
    ).toBe(calledOrder.calledAt);
    const asStaff = await request(app)
      .post("/api/v1/consumer/session/call-up")
      .set(auth(staffA));
    expect(asStaff.status).toBe(401);

    // 另一桌游客只能操作自己的会话，不会误释放本桌
    const otherTable = await newTable(storeAId, "S09");
    const otherSession = await openTable(otherTable);
    const otherHeld = await orderFor(
      otherSession,
      [{ storeGoodsId: goods2Id, quantity: 1 }],
      staffA,
      true,
    );
    const otherQr = await request(app)
      .get(`/api/v1/table-sessions/qr/${storeAId}/tables/${otherTable}`)
      .set(auth(superToken));
    const otherResolved = await request(app).post("/api/v1/consumer/qr/resolve").send({
      storeId: storeAId,
      tableId: otherTable,
      signature: otherQr.body.data.signature as string,
      partySize: 2,
    });
    expect(otherResolved.status).toBe(200);
    const otherToken = otherResolved.body.data.guestToken as string;
    // 另一桌游客只能操作自己的会话：起菜只释放另一桌，不改动本桌已写入的 calledAt
    const otherCalled = await request(app)
      .post("/api/v1/consumer/session/call-up")
      .set(auth(otherToken));
    expect(otherCalled.status).toBe(200);
    expect(otherCalled.body.data.id).toBe(otherSession);
    expect(
      otherCalled.body.data.orders.find(
        (order: { orderId: string }) => order.orderId === otherHeld.id,
      ).calledAt,
    ).toBeTruthy();
    const otherStaffDetail = await request(app)
      .get(`/api/v1/table-sessions/${otherSession}`)
      .set(auth(staffA));
    expect(otherStaffDetail.body.data.serving.state).toBe("SERVING");
    const firstAfterOther = await request(app)
      .get("/api/v1/consumer/session")
      .set(auth(guestToken));
    expect(
      firstAfterOther.body.data.orders.find(
        (order: { orderId: string }) => order.orderId === heldOrder.id,
      ).calledAt,
    ).toBe(calledOrder.calledAt);
  });
});
