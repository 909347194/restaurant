/**
 * 集成测试：多端写入口的「来源端」审计（多端可写，但每次写必须可排查）+ POST /orders 幂等键。
 *
 * 规则：
 * - 写入来源端由服务端从令牌来源推导：desktop-cashier 会话 = desktop-workbench；mobile-app 会话 = mobile-app；
 *   web 会话 = web；无员工上下文的系统流转（打印超时扫描等）= system。客户端无法自行声明；
 * - 日结锁定/反结、打印异常确认/补打、采购建单/审核入库、盘点调整、通用操作日志的留痕都带 source；
 * - 操作日志列表支持按 source 过滤（追查「这次改动来自哪一端」）；
 * - POST /orders 接受可选 clientRequestId：同门店重复提交返回原订单，不重复落单。
 */
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { ROLE_CODES, WRITE_SOURCE } from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
let superToken = "";
let hqId = "";
let storeId = "";
let goodsAId = "";
let goodsBId = "";
let storeGoodsAId = "";
let managerNo = "";
let managerPassword = "";
let managerWebToken = "";
let managerDesktopToken = "";
let managerMobileToken = "";
let printerId = "";
let seq = 0;

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

function decodePayload(token: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString("utf8")) as Record<
    string,
    unknown
  >;
}

async function login(
  employeeNo: string,
  password: string,
  client?: "web" | "desktop-cashier" | "mobile-app",
): Promise<{ accessToken: string; payload: Record<string, unknown> }> {
  const res = await request(app)
    .post("/api/v1/auth/login")
    .send({ employeeNo, password, ...(client ? { client } : {}) });
  if (res.status !== 200)
    throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
  const accessToken = res.body.data.accessToken as string;
  return { accessToken, payload: decodePayload(accessToken) };
}

async function createEmployee(
  name: string,
  role: (typeof ROLE_CODES)[keyof typeof ROLE_CODES],
  phone: string,
): Promise<string> {
  const created = await request(app)
    .post("/api/v1/employees")
    .set(auth(superToken))
    .send({
      name,
      phone,
      roles: [role],
      storeId,
      hireDate: "2026-01-01",
      monthlySalary: 8000,
      initialPassword: "Init@123456",
    });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return created.body.data.employeeNo as string;
}

async function createGoods(code: string, name: string, guidePrice: number): Promise<string> {
  const res = await request(app)
    .post("/api/v1/store/goods")
    .set(auth(superToken))
    .send({ code, name, guidePrice, minPrice: guidePrice - 5, maxPrice: guidePrice + 5 });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.id as string;
}

beforeAll(async () => {
  await pool.query(
    "TRUNCATE TABLE print_task_events, print_tasks, print_printers, inventory_count_items, inventory_counts, inventory_movements, purchase_order_items, purchase_orders, inventories, settlement_events, daily_settlements, operation_logs, orders, store_goods, goods_scope, goods, categories, stores, org_closure, org_units, refresh_tokens, employees RESTART IDENTITY CASCADE",
  );
  const hq = await seedHq();
  hqId = hq.id;
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [
    seeded.employeeNo,
  ]);
  superToken = (await login(seeded.employeeNo, SUPER_PASSWORD)).accessToken;

  const unit = await request(app)
    .post("/api/v1/store/org-units")
    .set(auth(superToken))
    .send({ code: "SRC_AUDIT_U", name: "来源审计一店", type: "STORE", parentId: hqId });
  expect(unit.status, JSON.stringify(unit.body)).toBe(201);
  const store = await request(app)
    .post("/api/v1/store/stores")
    .set(auth(superToken))
    .send({ orgUnitId: unit.body.data.id });
  expect(store.status, JSON.stringify(store.body)).toBe(201);
  storeId = store.body.data.id as string;

  goodsAId = await createGoods("AUD_A", "审计测试菜A", 30);
  goodsBId = await createGoods("AUD_B", "审计测试菜B", 20);
  const attached = await request(app)
    .post(`/api/v1/store/stores/${storeId}/goods`)
    .set(auth(superToken))
    .send({ goodsId: goodsAId });
  expect(attached.status, JSON.stringify(attached.body)).toBe(201);
  storeGoodsAId = attached.body.data.id as string;

  seq += 1;
  managerNo = await createEmployee(
    "审计店长",
    ROLE_CODES.STORE_MANAGER,
    `1391000${String(seq).padStart(4, "0")}`,
  );
  managerPassword = "Mgr@654321";
  const first = await login(managerNo, "Init@123456");
  const changed = await request(app)
    .post("/api/v1/auth/change-password")
    .set(auth(first.accessToken))
    .send({ oldPassword: "Init@123456", newPassword: managerPassword });
  expect(changed.status, JSON.stringify(changed.body)).toBe(200);
  managerWebToken = (await login(managerNo, managerPassword)).accessToken;
  managerDesktopToken = (await login(managerNo, managerPassword, "desktop-cashier")).accessToken;
  managerMobileToken = (await login(managerNo, managerPassword, "mobile-app")).accessToken;

  const printer = await request(app)
    .post("/api/v1/print/printers")
    .set(auth(superToken))
    .send({ storeId, code: "PRN_AUD_1", name: "审计后厨打印机", kind: "KITCHEN" });
  expect(printer.status, JSON.stringify(printer.body)).toBe(201);
  printerId = printer.body.data.id as string;
});

describe("令牌来源声明（src）", () => {
  it("desktop-cashier 令牌 src=desktop-workbench；mobile-app 令牌 src=mobile-app；web 无 src", async () => {
    const desktop = await login(managerNo, managerPassword, "desktop-cashier");
    const mobile = await login(managerNo, managerPassword, "mobile-app");
    const web = await login(managerNo, managerPassword, "web");
    expect(desktop.payload.src).toBe("desktop-workbench");
    expect(mobile.payload.src).toBe("mobile-app");
    expect("src" in web.payload).toBe(false);
  });

  it("刷新轮换沿用会话家族来源：mobile-app 刷新后仍是 mobile-app，desktop 刷新后仍是 desktop-workbench", async () => {
    for (const [client, expected] of [
      ["mobile-app", "mobile-app"],
      ["desktop-cashier", "desktop-workbench"],
    ] as const) {
      const res = await request(app)
        .post("/api/v1/auth/login")
        .send({ employeeNo: managerNo, password: managerPassword, client });
      expect(res.status).toBe(200);
      const cookie = (res.headers["set-cookie"]?.[0] ?? "").split(";")[0] ?? "";
      const refreshed = await request(app).post("/api/v1/auth/refresh").set("Cookie", cookie);
      expect(refreshed.status, JSON.stringify(refreshed.body)).toBe(200);
      expect(decodePayload(refreshed.body.data.accessToken).src).toBe(expected);
    }
  });

  it("不能伪造来源（client=desktop-workbench 由入参校验拒绝 400）", async () => {
    const res = await request(app)
      .post("/api/v1/auth/login")
      .send({ employeeNo: managerNo, password: managerPassword, client: "desktop-workbench" });
    expect(res.status).toBe(400);
  });
});

describe("日结：店外锁定/反结 与 店内操作同表留痕，按来源端可分辨", () => {
  let settlementId = "";

  it("桌面端店长锁定 → LOCK 事件 source=desktop-workbench", async () => {
    const res = await request(app)
      .post("/api/v1/settlements/lock")
      .set(auth(managerDesktopToken))
      .send({ storeId, bizDate: "2026-12-19", note: "桌面端日结" });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    settlementId = res.body.data.id as string;
  });

  it("网页端超管反结 → UNLOCK 事件 source=web（与桌面端锁定同一条审计链，来源可分辨）", async () => {
    const res = await request(app)
      .post(`/api/v1/settlements/${settlementId}/unlock`)
      .set(auth(superToken))
      .send({ reason: "财务复核后反结" });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  });

  it("员工 App 令牌锁定 → LOCK 事件 source=mobile-app", async () => {
    const res = await request(app)
      .post("/api/v1/settlements/lock")
      .set(auth(managerMobileToken))
      .send({ storeId, bizDate: "2026-12-18", note: "App 端日结" });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  });

  it("日结详情审计链：桌面锁定 / 网页反结 / App 锁定 来源端逐一正确", async () => {
    const detail = await request(app)
      .get(`/api/v1/settlements/${settlementId}`)
      .set(auth(superToken));
    expect(detail.status, JSON.stringify(detail.body)).toBe(200);
    const events = detail.body.data.events as Array<{ action: string; source: string }>;
    expect(events.map((e) => [e.action, e.source])).toEqual([
      ["UNLOCK", WRITE_SOURCE.WEB],
      ["LOCK", WRITE_SOURCE.DESKTOP_WORKBENCH],
    ]);

    const list = await request(app)
      .get("/api/v1/settlements")
      .query({ storeId, from: "2026-12-18", to: "2026-12-18" })
      .set(auth(superToken));
    const row = (list.body.data.list as Array<{ id: string }>).find((r) => r.id);
    expect(row).toBeTruthy();
    const appDetail = await request(app)
      .get(`/api/v1/settlements/${row!.id}`)
      .set(auth(superToken));
    expect((appDetail.body.data.events as Array<{ source: string }>)[0]!.source).toBe(
      WRITE_SOURCE.MOBILE_APP,
    );
  });
});

describe("库存：采购建单/审核、盘点调整的流水按来源端留痕", () => {
  let purchaseId = "";

  it("桌面端店长建单 → 采购单 source=desktop-workbench", async () => {
    const res = await request(app)
      .post("/api/v1/stock/purchases")
      .set(auth(managerDesktopToken))
      .send({
        storeId,
        supplierName: "审计供应商",
        items: [{ goodsId: goodsAId, quantity: 10, unitCost: 5 }],
      });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    purchaseId = res.body.data.id as string;
    expect(res.body.data.source).toBe(WRITE_SOURCE.DESKTOP_WORKBENCH);
    expect(res.body.data.approvedSource).toBeNull();
  });

  it("核对入库只在管理端：桌面端审核 403；网页端审核 → approvedSource=web，PURCHASE 流水 source=web", async () => {
    const denied = await request(app)
      .post(`/api/v1/stock/purchases/${purchaseId}/approve`)
      .set(auth(managerDesktopToken));
    expect(denied.status, JSON.stringify(denied.body)).toBe(403);

    const res = await request(app)
      .post(`/api/v1/stock/purchases/${purchaseId}/approve`)
      .set(auth(managerWebToken));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    // 建单来源仍是桌面端（谁收集的），审核来源是管理端（谁核对的）
    expect(res.body.data.source).toBe(WRITE_SOURCE.DESKTOP_WORKBENCH);
    expect(res.body.data.approvedSource).toBe(WRITE_SOURCE.WEB);

    const mv = await request(app)
      .get("/api/v1/stock/inventory-movements")
      .query({ storeId, goodsId: goodsAId, type: "PURCHASE" })
      .set(auth(superToken));
    expect(mv.status, JSON.stringify(mv.body)).toBe(200);
    const rows = mv.body.data.list as Array<{ source: string; refId: string }>;
    expect(rows.some((r) => r.refId === purchaseId && r.source === WRITE_SOURCE.WEB)).toBe(true);
  });

  it("盘点：桌面端录入 → source=desktop-workbench；管理端核对 → 盘点单 reviewedSource=web，COUNT_ADJUST 流水 source=web", async () => {
    const created = await request(app)
      .post("/api/v1/stock/inventory-counts")
      .set(auth(managerDesktopToken))
      .send({ storeId, note: "来源审计盘点", items: [{ goodsId: goodsAId, countedQuantity: 7 }] });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.data.source).toBe(WRITE_SOURCE.DESKTOP_WORKBENCH);
    expect(created.body.data.status).toBe("PENDING");
    const countId = created.body.data.id as string;

    // 桌面端不能核对（核对只在管理端）→ 403
    const desktopReview = await request(app)
      .post(`/api/v1/stock/inventory-counts/${countId}/review`)
      .set(auth(managerDesktopToken))
      .send({ action: "CONFIRM" });
    expect(desktopReview.status, JSON.stringify(desktopReview.body)).toBe(403);

    const reviewed = await request(app)
      .post(`/api/v1/stock/inventory-counts/${countId}/review`)
      .set(auth(superToken))
      .send({ action: "CONFIRM", note: "核对无误" });
    expect(reviewed.status, JSON.stringify(reviewed.body)).toBe(200);
    expect(reviewed.body.data.status).toBe("CONFIRMED");
    expect(reviewed.body.data.reviewedSource).toBe(WRITE_SOURCE.WEB);

    const mv = await request(app)
      .get("/api/v1/stock/inventory-movements")
      .query({ storeId, goodsId: goodsAId, type: "COUNT_ADJUST" })
      .set(auth(superToken));
    const rows = mv.body.data.list as Array<{ source: string; refType: string; refId: string }>;
    expect(
      rows.some(
        (r) =>
          r.refId === countId &&
          r.refType === "INVENTORY_COUNT" &&
          r.source === WRITE_SOURCE.WEB,
      ),
    ).toBe(true);
  });
});

describe("打印：人工确认/补打记人工来源端，系统自动流转记 system", () => {
  let taskId = "";

  it("桌面端创建打印任务 → 任务创建事件 source=desktop-workbench", async () => {
    const res = await request(app)
      .post("/api/v1/print/tasks")
      .set(auth(managerDesktopToken))
      .send({
        storeId,
        printerId,
        bizType: "KITCHEN",
        bizNo: "AUD-PRINT-1",
        templateId: "kitchen-default",
        payload: {},
      });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    taskId = res.body.data.id as string;
    const detail = await request(app).get(`/api/v1/print/tasks/${taskId}`).set(auth(superToken));
    const events = detail.body.data.events as Array<{ reason: string; source: string }>;
    expect(events[0]!.source).toBe(WRITE_SOURCE.DESKTOP_WORKBENCH);
  });

  it("超时扫描转 UNKNOWN → 系统流转事件 source=system", async () => {
    await pool.query(
      "UPDATE print_tasks SET status = 'SENT', dispatched_at = now() - interval '15 minutes' WHERE id = $1",
      [taskId],
    );
    const res = await request(app)
      .post("/api/v1/print/tasks/scan-timeout")
      .set(auth(managerDesktopToken));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const detail = await request(app).get(`/api/v1/print/tasks/${taskId}`).set(auth(superToken));
    const events = detail.body.data.events as Array<{ toStatus: string; source: string }>;
    const timeout = events.find((e) => e.toStatus === "UNKNOWN")!;
    expect(timeout.source).toBe(WRITE_SOURCE.SYSTEM);
  });

  it("网页端超管补打 → 新任务事件与源任务补打去向 audit 均 source=web", async () => {
    const res = await request(app)
      .post(`/api/v1/print/tasks/${taskId}/reprint`)
      .set(auth(superToken))
      .send({ note: "总部补打" });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const newTaskId = res.body.data.id as string;
    const fresh = await request(app).get(`/api/v1/print/tasks/${newTaskId}`).set(auth(superToken));
    expect((fresh.body.data.events as Array<{ source: string }>)[0]!.source).toBe(WRITE_SOURCE.WEB);

    const source = await request(app).get(`/api/v1/print/tasks/${taskId}`).set(auth(superToken));
    const reprintEvent = (
      source.body.data.events as Array<{ reason: string; source: string }>
    ).find((e) => e.reason.includes("已发起补打"))!;
    expect(reprintEvent.source).toBe(WRITE_SOURCE.WEB);
  });

  it("桌面端店长人工确认 → 确认事件 source=desktop-workbench", async () => {
    const res = await request(app)
      .post(`/api/v1/print/tasks/${taskId}/resolve`)
      .set(auth(managerDesktopToken))
      .send({ decision: "PRINTED", note: "桌面端核对已出纸" });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const detail = await request(app).get(`/api/v1/print/tasks/${taskId}`).set(auth(superToken));
    const events = detail.body.data.events as Array<{ reason: string; source: string }>;
    // 注意区分超时扫描的系统事件文案「…转人工确认…」与人工确认事件的「人工确认：说明」
    const resolved = events.find((e) => e.reason?.startsWith("人工确认："))!;
    expect(resolved.source).toBe(WRITE_SOURCE.DESKTOP_WORKBENCH);
  });
});

describe("通用操作日志：门面自动补来源端 + 列表按来源端筛选", () => {
  it("网页端超管改权限配置 → 总部级日志 source=web", async () => {
    const res = await request(app)
      .put(`/api/v1/rbac/roles/${ROLE_CODES.STORE_MANAGER}/permissions`)
      .set(auth(superToken))
      .send({ permissions: ["menu:store:write", "menu:price:write"] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const logs = await request(app)
      .get("/api/v1/operation-logs")
      .query({ action: "RBAC_CONFIG_CHANGE", source: WRITE_SOURCE.WEB })
      .set(auth(superToken));
    expect(logs.status, JSON.stringify(logs.body)).toBe(200);
    expect((logs.body.data.list as Array<{ source: string }>)[0]!.source).toBe(WRITE_SOURCE.WEB);
    // 恢复默认 RBAC 配置，避免影响后续用例（店长仍需门店经营权限）
    const reset = await request(app).post("/api/v1/rbac/reset").set(auth(superToken));
    expect(reset.status, JSON.stringify(reset.body)).toBe(200);
  });

  it("桌面端店长沽清 → ITEM_STATUS_CHANGE 日志 source=desktop-workbench，且可按 source=web 筛除", async () => {
    const res = await request(app)
      .patch(`/api/v1/store/stores/${storeId}/goods/${storeGoodsAId}`)
      .set(auth(managerDesktopToken))
      .send({ status: "SOLD_OUT" });
    expect(res.status, JSON.stringify(res.body)).toBe(200);

    const desktop = await request(app)
      .get("/api/v1/operation-logs")
      .query({ action: "ITEM_STATUS_CHANGE", source: WRITE_SOURCE.DESKTOP_WORKBENCH })
      .set(auth(superToken));
    expect(desktop.status, JSON.stringify(desktop.body)).toBe(200);
    const rows = desktop.body.data.list as Array<{ source: string; storeId: string }>;
    expect(
      rows.some((r) => r.storeId === storeId && r.source === WRITE_SOURCE.DESKTOP_WORKBENCH),
    ).toBe(true);

    const webOnly = await request(app)
      .get("/api/v1/operation-logs")
      .query({ action: "ITEM_STATUS_CHANGE", source: WRITE_SOURCE.WEB })
      .set(auth(superToken));
    expect(
      (webOnly.body.data.list as Array<{ storeId: string }>).some((r) => r.storeId === storeId),
    ).toBe(false);
  });

  it("非法 source 过滤值 400", async () => {
    const res = await request(app)
      .get("/api/v1/operation-logs")
      .query({ source: "desktop" })
      .set(auth(superToken));
    expect(res.status).toBe(400);
  });
});

describe("POST /orders 幂等键（clientRequestId）", () => {
  it("前置：把上一组用例沽清的菜恢复在售", async () => {
    const res = await request(app)
      .patch(`/api/v1/store/stores/${storeId}/goods/${storeGoodsAId}`)
      .set(auth(managerDesktopToken))
      .send({ status: "ON_SALE" });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  });

  it("同一 clientRequestId 重复提交返回原订单，不重复落单；不同键/不传键各自落新单", async () => {
    const body = {
      storeId,
      items: [{ storeGoodsId: storeGoodsAId, quantity: 1 }],
      remark: "幂等测试",
    };
    const first = await request(app)
      .post("/api/v1/orders")
      .set(auth(managerDesktopToken))
      .send({ ...body, clientRequestId: "audit-idem-key-1" });
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const orderId = first.body.data.id as string;

    const second = await request(app)
      .post("/api/v1/orders")
      .set(auth(managerDesktopToken))
      .send({ ...body, clientRequestId: "audit-idem-key-1" });
    expect(second.status, JSON.stringify(second.body)).toBe(201);
    expect(second.body.data.id).toBe(orderId);
    expect(second.body.data.orderNo).toBe(first.body.data.orderNo);

    // 契约边界：同 key 但不同 payload 也静默返回原单（靠客户端同意图同 key、换意图换 key）
    const sameKeyDifferentPayload = await request(app)
      .post("/api/v1/orders")
      .set(auth(managerDesktopToken))
      .send({ ...body, remark: "不同载荷但仍复用旧键", clientRequestId: "audit-idem-key-1" });
    expect(sameKeyDifferentPayload.status).toBe(201);
    expect(sameKeyDifferentPayload.body.data.id).toBe(orderId);

    const otherKey = await request(app)
      .post("/api/v1/orders")
      .set(auth(managerDesktopToken))
      .send({ ...body, clientRequestId: "audit-idem-key-2" });
    expect(otherKey.status).toBe(201);
    expect(otherKey.body.data.id).not.toBe(orderId);

    const noKey = await request(app)
      .post("/api/v1/orders")
      .set(auth(managerDesktopToken))
      .send(body);
    expect(noKey.status).toBe(201);
    expect(noKey.body.data.id).not.toBe(orderId);

    const [countRow] = (
      await pool.query("SELECT count(*)::int AS c FROM orders WHERE store_id = $1", [storeId])
    ).rows;
    expect(countRow.c).toBe(3);
  });

  it("clientRequestId 超长（>64）由入参校验拒绝 400", async () => {
    const res = await request(app)
      .post("/api/v1/orders")
      .set(auth(managerDesktopToken))
      .send({
        storeId,
        items: [{ storeGoodsId: storeGoodsAId, quantity: 1 }],
        clientRequestId: "x".repeat(65),
      });
    expect(res.status).toBe(400);
  });
});

describe("来源端审计巡检守卫", () => {
  it("关键写流程结束后：近 24 小时各来源审计表无 source=unknown", async () => {
    const res = await pool.query(`
      WITH recent_audit_rows AS (
        SELECT 'operation_logs'::text AS table_name, source, created_at AS occurred_at FROM operation_logs
        UNION ALL
        SELECT 'settlement_events', source, created_at FROM settlement_events
        UNION ALL
        SELECT 'print_task_events', source, created_at FROM print_task_events
        UNION ALL
        SELECT 'inventory_movements', source, created_at FROM inventory_movements
        UNION ALL
        SELECT 'purchase_orders', source, created_at FROM purchase_orders
        UNION ALL
        SELECT 'purchase_orders.approved_source', approved_source, COALESCE(approved_at, updated_at)
        FROM purchase_orders WHERE approved_source IS NOT NULL
        UNION ALL
        SELECT 'inventory_counts', source, created_at FROM inventory_counts
        UNION ALL
        SELECT 'inventory_counts.reviewed_source', reviewed_source, COALESCE(reviewed_at, updated_at)
        FROM inventory_counts WHERE reviewed_source IS NOT NULL
      )
      SELECT table_name, count(*)::int AS unknown_rows
      FROM recent_audit_rows
      WHERE source = 'unknown' AND occurred_at >= now() - interval '24 hours'
      GROUP BY table_name
      ORDER BY table_name
    `);
    expect(res.rows, `发现未标注写入来源端的审计行: ${JSON.stringify(res.rows)}`).toEqual([]);
  });
});
