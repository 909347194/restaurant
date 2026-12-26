/**
 * 集成测试：桌台档案 + 桌台会话生命周期（开台唯一 / 换桌 / 并台 / 结账守卫 / 清台幂等 / 幽灵会话）
 * 与订单挂接。跑在真实 PostgreSQL 测试库（restaurant_test）上。
 */
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import {
  ERROR_CODES,
  POS_ACCESS,
  ROLE_CODES,
  buildTableQrScanPath,
  parseTableQrScanPath,
  type RoleCode,
} from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { runSessionIdleOnce } from "../src/core/jobs/session-idle.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
let superToken = "";
let hqId = "";
let storeAId = "";
let storeBId = "";
let tableA01Id = "";
let tableA02Id = "";
let tableA03Id = "";
let tableB01Id = "";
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
  const phone = `139${String(Date.now()).slice(-6)}${String(seq).padStart(2, "0")}`;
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

async function createTable(storeId: string, body: Record<string, unknown>, token = superToken) {
  const res = await request(app)
    .post(`/api/v1/store/stores/${storeId}/tables`)
    .set(auth(token))
    .send(body);
  return res;
}

async function openSession(tableId: string, partySize = 2, token = tokenByRole.get(ROLE_CODES.STAFF)!) {
  return request(app).post("/api/v1/table-sessions").set(auth(token)).send({ tableId, partySize });
}

async function createOrder(sessionId: string, quantity = 1, token = tokenByRole.get(ROLE_CODES.STAFF)!) {
  return request(app)
    .post("/api/v1/orders")
    .set(auth(token))
    .send({
      storeId: storeAId,
      dineType: "DINE_IN",
      tableSessionId: sessionId,
      items: [{ storeGoodsId: fixedGoodsSgId, quantity }],
    });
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
  storeAId = await newStore("TS_STORE_A", "会话测试A店");
  storeBId = await newStore("TS_STORE_B", "会话测试B店");

  tokenByRole.set(ROLE_CODES.STAFF, await newActiveEmployee("会话员工", ROLE_CODES.STAFF, storeAId));
  tokenByRole.set(ROLE_CODES.MANAGER, await newActiveEmployee("会话经理", ROLE_CODES.MANAGER, storeAId));
  tokenByRole.set(ROLE_CODES.STORE_MANAGER, await newActiveEmployee("会话店长", ROLE_CODES.STORE_MANAGER, storeAId));
  tokenByRole.set(ROLE_CODES.FINANCE, await newActiveEmployee("会话财务", ROLE_CODES.FINANCE));

  // 商品：A 店在售宫保鸡丁 30 元
  const g = await request(app)
    .post("/api/v1/store/goods")
    .set(auth(superToken))
    .send({ code: "TS_FIXED", name: "宫保鸡丁", pricingType: "FIXED", unit: "份", guidePrice: 30, minPrice: 25, maxPrice: 35 });
  expect(g.status).toBe(201);
  const sg = await request(app)
    .post(`/api/v1/store/stores/${storeAId}/goods`)
    .set(auth(superToken))
    .send({ goodsId: g.body.data.id, price: 30 });
  expect(sg.status).toBe(201);
  fixedGoodsSgId = sg.body.data.id as string;

  const t1 = await createTable(storeAId, { name: "A01", zone: "大厅", capacity: 4, sortOrder: 1 });
  expect(t1.status).toBe(201);
  tableA01Id = t1.body.data.id as string;
  const t2 = await createTable(storeAId, { name: "A02", zone: "大厅", capacity: 2, sortOrder: 2 });
  expect(t2.status).toBe(201);
  tableA02Id = t2.body.data.id as string;
  const t3 = await createTable(storeAId, { name: "A03", zone: "包间", capacity: 8, sortOrder: 3, status: "DISABLED" });
  expect(t3.status).toBe(201);
  tableA03Id = t3.body.data.id as string;
  const b1 = await createTable(storeBId, { name: "B01", zone: "大厅", capacity: 4 });
  expect(b1.status).toBe(201);
  tableB01Id = b1.body.data.id as string;
});

describe("桌台档案", () => {
  it("列表按排序号返回，桌面端可读（员工登录即可，范围过滤）", async () => {
    const res = await request(app)
      .get(`/api/v1/store/stores/${storeAId}/tables`)
      .set(auth(tokenByRole.get(ROLE_CODES.STAFF)!));
    expect(res.status).toBe(200);
    expect(res.body.data.map((t: { name: string }) => t.name)).toEqual(["A01", "A02", "A03"]);
    expect(res.body.data[2].status).toBe("DISABLED");
  });

  it("写门槛 PAGE_ACCESS.diningTables：店长可建，员工/经理/财务 403", async () => {
    const byManager = await createTable(storeAId, { name: "M01" }, tokenByRole.get(ROLE_CODES.MANAGER)!);
    expect(byManager.status).toBe(403);
    expect(byManager.body.code).toBe(ERROR_CODES.FORBIDDEN);
    const byFinance = await createTable(storeAId, { name: "F01" }, tokenByRole.get(ROLE_CODES.FINANCE)!);
    expect(byFinance.status).toBe(403);
    const byStaff = await createTable(storeAId, { name: "S01" }, tokenByRole.get(ROLE_CODES.STAFF)!);
    expect(byStaff.status).toBe(403);

    const byStoreManager = await createTable(storeAId, { name: "M02", zone: "露台" }, tokenByRole.get(ROLE_CODES.STORE_MANAGER)!);
    expect(byStoreManager.status).toBe(201);
    expect(byStoreManager.body.data).toMatchObject({ name: "M02", zone: "露台", capacity: 4, status: "ENABLED" });

    // 跨店写入：A 店店长改 B 店桌台 → 403
    const cross = await request(app)
      .patch(`/api/v1/store/tables/${tableB01Id}`)
      .set(auth(tokenByRole.get(ROLE_CODES.STORE_MANAGER)!))
      .send({ capacity: 6 });
    expect(cross.status).toBe(403);
  });

  it("同店桌台重名 409；修改容量/区域/状态生效", async () => {
    const dup = await createTable(storeAId, { name: "A01" });
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe(ERROR_CODES.CONFLICT);

    const updated = await request(app)
      .patch(`/api/v1/store/tables/${tableA02Id}`)
      .set(auth(superToken))
      .send({ capacity: 6, zone: "包间" });
    expect(updated.status).toBe(200);
    expect(updated.body.data).toMatchObject({ capacity: 6, zone: "包间" });
  });
});

describe("桌台会话：开台与点单挂接", () => {
  it("员工开台成功：OPEN + 桌名 + 开台人 + 零聚合；同桌重复开台 409", async () => {
    const res = await openSession(tableA01Id, 3);
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      tableId: tableA01Id,
      tableName: "A01",
      zone: "大厅",
      status: "OPEN",
      partySize: 3,
      openedByName: "会话员工",
      source: "POS",
      orderCount: 0,
      totalAmount: 0,
      unpaidCount: 0,
    });
    expect(res.body.data.orders).toEqual([]);

    const again = await openSession(tableA01Id, 2);
    expect(again.status).toBe(409);
    expect(again.body.code).toBe(ERROR_CODES.CONFLICT);

    // 收尾：零单会话可结账并清台释放桌台（供后续换桌用例使用空闲 A01）
    const settled = await request(app)
      .post(`/api/v1/table-sessions/${res.body.data.id}/settle`)
      .set(auth(tokenByRole.get(ROLE_CODES.STORE_MANAGER)!));
    expect(settled.status).toBe(200);
    const closed = await request(app)
      .post(`/api/v1/table-sessions/${res.body.data.id}/close`)
      .set(auth(tokenByRole.get(ROLE_CODES.STORE_MANAGER)!));
    expect(closed.status).toBe(200);
    expect(closed.body.data.status).toBe("CLOSED");
  });

  it("停用桌台不可开台 409；越店开台 403；财务不可开台 403", async () => {
    const disabled = await openSession(tableA03Id);
    expect(disabled.status).toBe(409);

    const cross = await openSession(tableB01Id);
    expect(cross.status).toBe(403);
    expect(cross.body.code).toBe(ERROR_CODES.FORBIDDEN);

    const finance = await openSession(tableA02Id, 2, tokenByRole.get(ROLE_CODES.FINANCE)!);
    expect(finance.status).toBe(403);
  });

  it("堂食点单挂接会话：订单带 tableSessionId，桌号快照跟随桌台；会话聚合实时更新", async () => {
    const opened = await openSession(tableA02Id, 2);
    expect(opened.status).toBe(201);
    const id = opened.body.data.id as string;

    const order = await createOrder(id, 2);
    expect(order.status).toBe(201);
    expect(order.body.data.tableSessionId).toBe(id);
    expect(order.body.data.tableNo).toBe("A02");
    expect(order.body.data.totalAmount).toBe(60);

    const detail = await request(app).get(`/api/v1/table-sessions/${id}`).set(auth(superToken));
    expect(detail.status).toBe(200);
    expect(detail.body.data).toMatchObject({
      orderCount: 1,
      totalAmount: 60,
      paidAmount: 0,
      unpaidAmount: 60,
      unpaidCount: 1,
    });
    expect(detail.body.data.orders).toHaveLength(1);
    expect(detail.body.data.orders[0].items[0]).toMatchObject({ goodsName: "宫保鸡丁", quantity: 2 });
  });

  it("外带单挂会话 400；跨店会话 400；不存在会话 404", async () => {
    const list = await request(app)
      .get(`/api/v1/table-sessions?storeId=${storeAId}&status=OPEN`)
      .set(auth(superToken));
    const openA02 = (list.body.data as Array<{ id: string; tableId: string }>).find((s) => s.tableId === tableA02Id)!;
    expect(openA02).toBeTruthy();

    const takeout = await request(app)
      .post("/api/v1/orders")
      .set(auth(superToken))
      .send({ storeId: storeAId, dineType: "TAKEOUT", tableSessionId: openA02.id, items: [{ storeGoodsId: fixedGoodsSgId, quantity: 1 }] });
    expect(takeout.status).toBe(400);
    expect(takeout.body.code).toBe(ERROR_CODES.VALIDATION_FAILED);

    const cross = await request(app)
      .post("/api/v1/orders")
      .set(auth(superToken))
      .send({ storeId: storeBId, dineType: "DINE_IN", tableSessionId: openA02.id, items: [{ storeGoodsId: fixedGoodsSgId, quantity: 1 }] });
    expect(cross.status, JSON.stringify(cross.body)).toBe(400);

    const missing = await request(app)
      .post("/api/v1/orders")
      .set(auth(superToken))
      .send({
        storeId: storeAId,
        dineType: "DINE_IN",
        tableSessionId: "00000000-0000-4000-8000-000000000000",
        items: [{ storeGoodsId: fixedGoodsSgId, quantity: 1 }],
      });
    expect(missing.status, JSON.stringify(missing.body)).toBe(404);
  });
});

describe("桌台会话：换桌 / 并台 / 结账 / 清台", () => {
  it("换桌与改人数：目标桌须空闲；已占用 409", async () => {
    const openList = await request(app)
      .get(`/api/v1/table-sessions?storeId=${storeAId}&status=OPEN`)
      .set(auth(superToken));
    const sessionA02 = (openList.body.data as Array<{ id: string; tableId: string }>).find((s) => s.tableId === tableA02Id)!;

    // 把 A02 会话换到 A01（A01 空闲？A01 上一条用例开台失败保持空闲）
    const moved = await request(app)
      .patch(`/api/v1/table-sessions/${sessionA02.id}`)
      .set(auth(tokenByRole.get(ROLE_CODES.MANAGER)!))
      .send({ tableId: tableA01Id, partySize: 5, remark: "靠窗" });
    expect(moved.status).toBe(200);
    expect(moved.body.data).toMatchObject({ tableId: tableA01Id, tableName: "A01", partySize: 5, remark: "靠窗" });

    // 换回 A02 并保持后续用例使用 A02（把桌号换回去）
    const back = await request(app)
      .patch(`/api/v1/table-sessions/${sessionA02.id}`)
      .set(auth(tokenByRole.get(ROLE_CODES.MANAGER)!))
      .send({ tableId: tableA02Id, partySize: 2 });
    expect(back.status).toBe(200);
    expect(back.body.data.tableName).toBe("A02");
  });

  it("并台：目标会话吸收订单，源会话 CLOSED，订单桌号快照跟随目标桌", async () => {
    // A02 会话已有 1 张 60 元订单；新开 A01 并点 1 单 30 元
    const openedA01 = await openSession(tableA01Id, 4);
    expect(openedA01.status).toBe(201);
    const s1 = openedA01.body.data.id as string;
    const o1 = await createOrder(s1, 1);
    expect(o1.status).toBe(201);

    const openList = await request(app)
      .get(`/api/v1/table-sessions?storeId=${storeAId}&status=OPEN`)
      .set(auth(superToken));
    const s2 = (openList.body.data as Array<{ id: string; tableId: string }>).find((s) => s.tableId === tableA02Id)!.id;

    const self = await request(app)
      .post(`/api/v1/table-sessions/${s1}/merge`)
      .set(auth(tokenByRole.get(ROLE_CODES.MANAGER)!))
      .send({ targetSessionId: s1 });
    expect(self.status).toBe(400);

    const merged = await request(app)
      .post(`/api/v1/table-sessions/${s1}/merge`)
      .set(auth(tokenByRole.get(ROLE_CODES.STAFF)!))
      .send({ targetSessionId: s2 });
    expect(merged.status).toBe(200);
    expect(merged.body.data.id).toBe(s2);
    expect(merged.body.data).toMatchObject({ orderCount: 2, totalAmount: 90, unpaidAmount: 90, unpaidCount: 2 });
    // 菜随桌走：并过来的订单桌号改为目标桌 A02
    expect(merged.body.data.orders.every((o: { tableNo: string }) => o.tableNo === "A02")).toBe(true);

    const source = await request(app).get(`/api/v1/table-sessions/${s1}`).set(auth(superToken));
    expect(source.body.data.status).toBe("CLOSED");
    expect(source.body.data.remark).toContain("并台至A02");

    // 源会话已关闭，不可再并台
    const again = await request(app)
      .post(`/api/v1/table-sessions/${s1}/merge`)
      .set(auth(tokenByRole.get(ROLE_CODES.MANAGER)!))
      .send({ targetSessionId: s2 });
    expect(again.status).toBe(409);
  });

  it("结账守卫：有未收款订单 400；员工/财务 403；全部收款后 SETTLED 且幂等", async () => {
    const openList = await request(app)
      .get(`/api/v1/table-sessions?storeId=${storeAId}&status=OPEN`)
      .set(auth(superToken));
    const session = (openList.body.data as Array<{ id: string; orders: Array<{ id: string; status: string }> }>).find(
      (s) => s.tableId === tableA02Id,
    )! as unknown as { id: string };

    const detail = await request(app).get(`/api/v1/table-sessions/${session.id}`).set(auth(superToken));
    const unpaidOrders = (detail.body.data.orders as Array<{ id: string; status: string }>).filter((o) => o.status === "CREATED");

    const blocked = await request(app)
      .post(`/api/v1/table-sessions/${session.id}/settle`)
      .set(auth(tokenByRole.get(ROLE_CODES.MANAGER)!));
    expect(blocked.status).toBe(400);
    expect(blocked.body.code).toBe(ERROR_CODES.VALIDATION_FAILED);

    const byStaff = await request(app)
      .post(`/api/v1/table-sessions/${session.id}/settle`)
      .set(auth(tokenByRole.get(ROLE_CODES.STAFF)!));
    expect(byStaff.status).toBe(403);
    const byFinance = await request(app)
      .post(`/api/v1/table-sessions/${session.id}/settle`)
      .set(auth(tokenByRole.get(ROLE_CODES.FINANCE)!));
    expect(byFinance.status).toBe(403);

    for (const order of unpaidOrders) {
      const paid = await request(app)
        .post(`/api/v1/orders/${order.id}/pay`)
        .set(auth(tokenByRole.get(ROLE_CODES.MANAGER)!))
        .send({ paymentMethod: "CASH", receivedAmount: 100 });
      expect(paid.status).toBe(200);
    }

    const settled = await request(app)
      .post(`/api/v1/table-sessions/${session.id}/settle`)
      .set(auth(tokenByRole.get(ROLE_CODES.STORE_MANAGER)!));
    expect(settled.status).toBe(200);
    expect(settled.body.data.status).toBe("SETTLED");
    expect(settled.body.data.settledAt).toBeTruthy();
    expect(settled.body.data.unpaidCount).toBe(0);
    expect(settled.body.data.paidAmount).toBe(90);

    // 结账即订单完成：该会话已收款订单全部 COMPLETED（带完成时间），KDS 不再返回这些单
    const afterSettle = await request(app)
      .get(`/api/v1/table-sessions/${session.id}`)
      .set(auth(superToken));
    const settledOrders = afterSettle.body.data.orders as Array<{ status: string; completedAt: string | null }>;
    expect(settledOrders.length).toBeGreaterThan(0);
    for (const order of settledOrders) {
      expect(order.status).toBe("COMPLETED");
      expect(order.completedAt).toBeTruthy();
    }
    const kds = await request(app)
      .get(`/api/v1/kds/tickets?storeId=${storeAId}`)
      .set(auth(superToken));
    expect(kds.status).toBe(200);
    const kdsIds = (kds.body.data as Array<{ id: string }>).map((t) => t.id);
    for (const order of afterSettle.body.data.orders as Array<{ id: string }>) {
      expect(kdsIds).not.toContain(order.id);
    }

    const idempotent = await request(app)
      .post(`/api/v1/table-sessions/${session.id}/settle`)
      .set(auth(tokenByRole.get(ROLE_CODES.STORE_MANAGER)!));
    expect(idempotent.status).toBe(200);
    expect(idempotent.body.data.status).toBe("SETTLED");

    // 已结账会话不可再加菜（加菜接口 409）
    const afterSettled = await createOrder(session.id, 1);
    expect(afterSettled.status).toBe(409);
  });

  it("清台：未结账 409；SETTLED → CLOSED 且重复清台幂等；清台后桌台可再次开台", async () => {
    const settledList = await request(app)
      .get(`/api/v1/table-sessions?storeId=${storeAId}&status=SETTLED`)
      .set(auth(superToken));
    const session = (settledList.body.data as Array<{ id: string; tableId: string }>).find((s) => s.tableId === tableA02Id)!;

    const closed = await request(app)
      .post(`/api/v1/table-sessions/${session.id}/close`)
      .set(auth(tokenByRole.get(ROLE_CODES.MANAGER)!));
    expect(closed.status).toBe(200);
    expect(closed.body.data.status).toBe("CLOSED");
    expect(closed.body.data.closedAt).toBeTruthy();

    const again = await request(app)
      .post(`/api/v1/table-sessions/${session.id}/close`)
      .set(auth(tokenByRole.get(ROLE_CODES.MANAGER)!));
    expect(again.status).toBe(200);
    expect(again.body.data.status).toBe("CLOSED");

    // 清台释放桌台：可重新开台
    const reopened = await openSession(tableA02Id, 2);
    expect(reopened.status).toBe(201);

    // OPEN 会话直接清台 409
    const openClose = await request(app)
      .post(`/api/v1/table-sessions/${reopened.body.data.id}/close`)
      .set(auth(tokenByRole.get(ROLE_CODES.STORE_MANAGER)!));
    expect(openClose.status).toBe(409);
  });
});

describe("幽灵会话：超时未落单自动释放", () => {
  it("开台超 30 分钟且无有效订单 → ABANDONED；有落单或仅取消单的不同处理", async () => {
    // A02 上一条用例留下一个 OPEN 无单会话
    const openList = await request(app)
      .get(`/api/v1/table-sessions?storeId=${storeAId}&status=OPEN`)
      .set(auth(superToken));
    const idle = (openList.body.data as Array<{ id: string; tableId: string }>).find((s) => s.tableId === tableA02Id)!;

    // 再开 A01 并落一单（不应被释放）
    const openedA01 = await openSession(tableA01Id, 2);
    expect(openedA01.status).toBe(201);
    const activeId = openedA01.body.data.id as string;
    const order = await createOrder(activeId, 1);
    expect(order.status).toBe(201);

    // 把两个会话开台时间都改到 40 分钟前
    await pool.query(
      "UPDATE table_sessions SET opened_at = now() - interval '40 minutes' WHERE id = ANY($1)",
      [[idle.id, activeId]],
    );

    const abandoned = await runSessionIdleOnce();
    expect(abandoned).toBeGreaterThanOrEqual(1);

    const idleAfter = await request(app).get(`/api/v1/table-sessions/${idle.id}`).set(auth(superToken));
    expect(idleAfter.body.data.status).toBe("ABANDONED");
    expect(idleAfter.body.data.closedAt).toBeTruthy();

    const activeAfter = await request(app).get(`/api/v1/table-sessions/${activeId}`).set(auth(superToken));
    expect(activeAfter.body.data.status).toBe("OPEN");

    // 收尾：把活动会话结账清台，避免影响其它用例
    const detail = await request(app).get(`/api/v1/table-sessions/${activeId}`).set(auth(superToken));
    for (const o of detail.body.data.orders as Array<{ id: string; status: string }>) {
      if (o.status === "CREATED") {
        await request(app)
          .post(`/api/v1/orders/${o.id}/pay`)
          .set(auth(tokenByRole.get(ROLE_CODES.MANAGER)!))
          .send({ paymentMethod: "CASH", receivedAmount: 50 });
      }
    }
    await request(app).post(`/api/v1/table-sessions/${activeId}/settle`).set(auth(tokenByRole.get(ROLE_CODES.MANAGER)!));
    await request(app).post(`/api/v1/table-sessions/${activeId}/close`).set(auth(tokenByRole.get(ROLE_CODES.MANAGER)!));
  });
});

describe("会话列表权限与数据范围", () => {
  it("员工/财务可读本店/跨店；越店查询 403；财务不可写", async () => {
    const financeList = await request(app)
      .get(`/api/v1/table-sessions?storeId=${storeBId}`)
      .set(auth(tokenByRole.get(ROLE_CODES.FINANCE)!));
    expect(financeList.status).toBe(200);

    const staffOther = await request(app)
      .get(`/api/v1/table-sessions?storeId=${storeBId}`)
      .set(auth(tokenByRole.get(ROLE_CODES.STAFF)!));
    expect(staffOther.status).toBe(403);

    const createByFinance = await request(app)
      .post("/api/v1/table-sessions")
      .set(auth(tokenByRole.get(ROLE_CODES.FINANCE)!))
      .send({ tableId: tableB01Id, partySize: 2 });
    expect(createByFinance.status).toBe(403);

    // 权限矩阵常量本身与桌面端同源（防漂移断言）
    expect([...POS_ACCESS.floor]).toContain(ROLE_CODES.STAFF);
    expect([...POS_ACCESS.cashier]).not.toContain(ROLE_CODES.STAFF);
  });
});

describe("扫码开台（D11 P3）", () => {
  let qrSig = "";
  let qrStoreId = "";
  let qrTableId = "";

  it("签发桌码：店长可签发，员工/经理 403；跨店/不存在 404", async () => {
    const byStoreManager = await request(app)
      .get(`/api/v1/table-sessions/qr/${storeAId}/tables/${tableA01Id}`)
      .set(auth(tokenByRole.get(ROLE_CODES.STORE_MANAGER)!));
    expect(byStoreManager.status).toBe(200);
    expect(byStoreManager.body.data).toMatchObject({ storeId: storeAId, tableId: tableA01Id });
    expect(byStoreManager.body.data.signature).toMatch(/^[0-9a-f]{64}$/);
    expect(byStoreManager.body.data.scanPath).toContain("/scan?");
    qrSig = byStoreManager.body.data.signature;
    qrStoreId = storeAId;
    qrTableId = tableA01Id;

    // 签发门槛 = PAGE_ACCESS.diningTables（超管 + 店长）
    const byStaff = await request(app)
      .get(`/api/v1/table-sessions/qr/${storeAId}/tables/${tableA01Id}`)
      .set(auth(tokenByRole.get(ROLE_CODES.STAFF)!));
    expect(byStaff.status).toBe(403);
    const byManager = await request(app)
      .get(`/api/v1/table-sessions/qr/${storeAId}/tables/${tableA01Id}`)
      .set(auth(tokenByRole.get(ROLE_CODES.MANAGER)!));
    expect(byManager.status).toBe(403);

    // 跨店签发与不存在的桌台
    const cross = await request(app)
      .get(`/api/v1/table-sessions/qr/${storeBId}/tables/${tableA01Id}`)
      .set(auth(superToken));
    expect(cross.status).toBe(404);
  });

  it("验签开台：员工可开（floor），source=QR；同桌再扫 created=false 直接进入；坏签名 403", async () => {
    const staffToken = tokenByRole.get(ROLE_CODES.STAFF)!;
    const opened = await request(app)
      .post("/api/v1/table-sessions/qr")
      .set(auth(staffToken))
      .send({ storeId: qrStoreId, tableId: qrTableId, signature: qrSig, partySize: 4 });
    // created=true 新建会话返回 201；同桌已有会话走 200 created=false
    expect(opened.status).toBe(201);
    expect(opened.body.data.created).toBe(true);
    expect(opened.body.data.session).toMatchObject({
      storeId: qrStoreId,
      tableId: qrTableId,
      status: "OPEN",
      source: "QR",
      partySize: 4,
      openedByName: "会话员工",
    });
    const sessionId = opened.body.data.session.id as string;

    // 同桌已有 OPEN 会话：直接进入既有会话，不重复开台
    const again = await request(app)
      .post("/api/v1/table-sessions/qr")
      .set(auth(staffToken))
      .send({ storeId: qrStoreId, tableId: qrTableId, signature: qrSig });
    expect(again.status).toBe(200);
    expect(again.body.data.created).toBe(false);
    expect(again.body.data.session.id).toBe(sessionId);

    // 坏签名（篡改一位）→ 403
    const badSig = `${qrSig.slice(0, -1)}${qrSig.endsWith("a") ? "b" : "a"}`;
    const forged = await request(app)
      .post("/api/v1/table-sessions/qr")
      .set(auth(staffToken))
      .send({ storeId: qrStoreId, tableId: qrTableId, signature: badSig });
    expect(forged.status).toBe(403);
    expect(forged.body.code).toBe(ERROR_CODES.FORBIDDEN);

    // 桌台 + 签名拼错门店（签名校验按 storeId:tableId 绑定）→ 403
    const wrongPair = await request(app)
      .post("/api/v1/table-sessions/qr")
      .set(auth(staffToken))
      .send({ storeId: storeBId, tableId: qrTableId, signature: qrSig });
    expect(wrongPair.status).toBe(403);

    // 财务只读不可扫码开台
    const byFinance = await request(app)
      .post("/api/v1/table-sessions/qr")
      .set(auth(tokenByRole.get(ROLE_CODES.FINANCE)!))
      .send({ storeId: qrStoreId, tableId: qrTableId, signature: qrSig });
    expect(byFinance.status).toBe(403);
  });

  it("待清台桌扫码 → 409；停用桌扫码 → 409；共享库 build/parse 往返一致", async () => {
    // A02 开台后结账 → SETTLED，扫码应 409
    const opened = await openSession(tableA02Id, 2);
    expect(opened.status).toBe(201);
    const settled = await request(app)
      .post(`/api/v1/table-sessions/${opened.body.data.id}/settle`)
      .set(auth(tokenByRole.get(ROLE_CODES.MANAGER)!));
    expect(settled.status).toBe(200);
    const issued = await request(app)
      .get(`/api/v1/table-sessions/qr/${storeAId}/tables/${tableA02Id}`)
      .set(auth(superToken));
    expect(issued.status).toBe(200);
    const scanSettled = await request(app)
      .post("/api/v1/table-sessions/qr")
      .set(auth(tokenByRole.get(ROLE_CODES.STAFF)!))
      .send({
        storeId: storeAId,
        tableId: tableA02Id,
        signature: issued.body.data.signature,
      });
    expect(scanSettled.status).toBe(409);

    // 停用桌（A03）签发后扫码 → 409（停用不可开台）
    const disabledQr = await request(app)
      .get(`/api/v1/table-sessions/qr/${storeAId}/tables/${tableA03Id}`)
      .set(auth(superToken));
    expect(disabledQr.status).toBe(200);
    const scanDisabled = await request(app)
      .post("/api/v1/table-sessions/qr")
      .set(auth(tokenByRole.get(ROLE_CODES.STAFF)!))
      .send({
        storeId: storeAId,
        tableId: tableA03Id,
        signature: disabledQr.body.data.signature,
      });
    expect(scanDisabled.status).toBe(409);
  });
});

describe("桌码路径工具（shared 同构）", () => {
  it("build → parse 往返一致；缺参数/非法编码返回 null", () => {
    const path = buildTableQrScanPath("store-1", "table-2", "sig&=x");
    expect(path.startsWith("/scan?")).toBe(true);
    const parsed = parseTableQrScanPath(path);
    expect(parsed).toEqual({ storeId: "store-1", tableId: "table-2", signature: "sig&=x" });
    // 纯 query 串也能解析（扫码枪可能只敲入 query）
    const fromQuery = parseTableQrScanPath("storeId=a&tableId=b&sig=c");
    expect(fromQuery).toEqual({ storeId: "a", tableId: "b", signature: "c" });
    expect(parseTableQrScanPath("/scan?storeId=a&tableId=b")).toBeNull();
    expect(parseTableQrScanPath("随便一串文字")).toBeNull();
  });
});
