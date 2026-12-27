/**
 * 集成测试：供应商主数据 + 应付账款闭环。
 * - 采购单审核入库 → 同事务生成一条应付（金额 = 采购单合计，归属入库日与门店，供应商取主数据快照）；
 * - 付款可分次登记：部分付款 → PARTIAL，付清 → PAID；超付 400、已付清再付 409；
 * - 汇总：本期新增应付 / 本期已付 / 累计未付余额（部分付款只算差额）；
 * - 权限：供应商读放开门店管理层、写只归总部；应付整路由只归总部（门店 403）；
 * - 幂等：同一采购单不会生成第二条应付（DB 唯一约束 + onConflictDoNothing）。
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
let storeId = "";
let goodsId = "";
let today = "";

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}
const beijingToday = (): string => new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);

async function login(employeeNo: string, password: string): Promise<string> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200) throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data.accessToken as string;
}

let seq = 0;
async function newActiveEmployee(role: RoleCode, store?: string): Promise<string> {
  seq += 1;
  const phone = `137${String(Date.now()).slice(-6)}${String(seq).padStart(2, "0")}`;
  const created = await request(app)
    .post("/api/v1/employees")
    .set(auth(superToken))
    .send({
      name: `应付测试员${seq}`,
      phone,
      roles: [role],
      ...(store ? { storeId: store } : {}),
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

/** 建一张采购单并审核入库，返回采购单。 */
async function createApprovedPurchase(body: Record<string, unknown>) {
  const purchase = await request(app)
    .post("/api/v1/stock/purchases")
    .set(auth(superToken))
    .send({ storeId, items: [{ goodsId, quantity: 10, unitCost: 12.5 }], ...body });
  expect(purchase.status).toBe(201);
  const approved = await request(app)
    .post(`/api/v1/stock/purchases/${purchase.body.data.id}/approve`)
    .set(auth(superToken));
  expect(approved.status).toBe(200);
  return purchase.body.data as { id: string; orderNo: string; totalAmount: number };
}

async function payablesOf(purchaseOrderNo: string) {
  const res = await request(app)
    .get(`/api/v1/payables?startDate=${today}&endDate=${today}&pageSize=100`)
    .set(auth(superToken));
  expect(res.status).toBe(200);
  return (res.body.data.list as Array<Record<string, unknown>>).filter(
    (r) => r.purchaseOrderNo === purchaseOrderNo,
  );
}

beforeAll(async () => {
  await pool.query(
    `TRUNCATE TABLE payable_payments, payables, suppliers, expenses, store_targets,
       inventory_movements, inventories, purchase_order_items,
       purchase_orders, order_adjustments, order_items, orders, store_goods, goods_scope, goods,
       categories, stores, org_closure, org_units, refresh_tokens, employees RESTART IDENTITY CASCADE`,
  );
  const hq = await seedHq();
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [
    seeded.employeeNo,
  ]);
  superToken = await login(seeded.employeeNo, SUPER_PASSWORD);
  today = beijingToday();

  const unit = await request(app)
    .post("/api/v1/store/org-units")
    .set(auth(superToken))
    .send({ code: "PAY_STORE", name: "应付测试店", type: "STORE", parentId: hq.id });
  expect(unit.status).toBe(201);
  const store = await request(app)
    .post("/api/v1/store/stores")
    .set(auth(superToken))
    .send({ orgUnitId: unit.body.data.id });
  expect(store.status).toBe(201);
  storeId = store.body.data.id as string;

  const goods = await request(app)
    .post("/api/v1/store/goods")
    .set(auth(superToken))
    .send({
      code: "PAY_GOODS",
      name: "应付测试食材",
      pricingType: "FIXED",
      unit: "斤",
      guidePrice: 10,
      minPrice: 5,
      maxPrice: 20,
    });
  expect(goods.status).toBe(201);
  goodsId = goods.body.data.id as string;
});

describe("供应商主数据", () => {
  it("总部可建、可改名、可停用；重名 409；门店只读不可写", async () => {
    const created = await request(app)
      .post("/api/v1/suppliers")
      .set(auth(superToken))
      .send({ name: "测试蔬菜商", contactName: "张师傅", phone: "027-12345678" });
    expect(created.status).toBe(201);
    expect(created.body.data.status).toBe("ACTIVE");

    const dup = await request(app)
      .post("/api/v1/suppliers")
      .set(auth(superToken))
      .send({ name: "测试蔬菜商" });
    expect(dup.status).toBe(409);

    const renamed = await request(app)
      .patch(`/api/v1/suppliers/${created.body.data.id}`)
      .set(auth(superToken))
      .send({ contactName: "李师傅" });
    expect(renamed.status).toBe(200);
    expect(renamed.body.data.contactName).toBe("李师傅");

    const storeManager = await newActiveEmployee(ROLE_CODES.STORE_MANAGER, storeId);
    const read = await request(app).get("/api/v1/suppliers?pageSize=5").set(auth(storeManager));
    expect(read.status).toBe(200);
    expect(read.body.data.list.length).toBeGreaterThan(0);
    const write = await request(app)
      .post("/api/v1/suppliers")
      .set(auth(storeManager))
      .send({ name: "门店私加供应商" });
    expect(write.status).toBe(403);
  });
});

describe("应付：采购入库自动生成 + 分次付款", () => {
  it("审核入库生成一条应付；重复审核被拦，不会出现第二条", async () => {
    const supplier = await request(app)
      .post("/api/v1/suppliers")
      .set(auth(superToken))
      .send({ name: "测试肉品商" });
    expect(supplier.status).toBe(201);

    const purchase = await createApprovedPurchase({ supplierId: supplier.body.data.id });
    const rows = await payablesOf(purchase.orderNo);
    expect(rows).toHaveLength(1);
    const payable = rows[0]!;
    expect(payable.supplierName).toBe("测试肉品商");
    expect(payable.amount).toBe(125);
    expect(payable.status).toBe("UNPAID");
    expect(payable.balance).toBe(125);
    expect(payable.bizDate).toBe(today);

    const again = await request(app)
      .post(`/api/v1/stock/purchases/${purchase.id}/approve`)
      .set(auth(superToken));
    expect(again.status).toBe(409);
    expect(await payablesOf(purchase.orderNo)).toHaveLength(1);
  });

  it("供应商名称以主数据为准：手填名称被主数据名称覆盖", async () => {
    const supplier = await request(app)
      .post("/api/v1/suppliers")
      .set(auth(superToken))
      .send({ name: "测试粮油商" });
    const purchase = await createApprovedPurchase({
      supplierId: supplier.body.data.id,
      supplierName: "随便写的名字",
    });
    const [payable] = await payablesOf(purchase.orderNo);
    expect(payable?.supplierName).toBe("测试粮油商");
  });

  it("部分付款 → PARTIAL，付清 → PAID；超付 400、付清后再付 409", async () => {
    const purchase = await createApprovedPurchase({ supplierName: "临时供应商" });
    const [payable] = await payablesOf(purchase.orderNo);
    const id = payable!.id as string;

    const over = await request(app)
      .post(`/api/v1/payables/${id}/payments`)
      .set(auth(superToken))
      .send({ amount: 999, paidOn: today, method: "BANK" });
    expect(over.status).toBe(400);

    const half = await request(app)
      .post(`/api/v1/payables/${id}/payments`)
      .set(auth(superToken))
      .send({ amount: 60, paidOn: today, method: "BANK", note: "先付一半" });
    expect(half.status).toBe(201);
    expect(half.body.data.status).toBe("PARTIAL");
    expect(half.body.data.paidAmount).toBe(60);
    expect(half.body.data.balance).toBe(65);

    const rest = await request(app)
      .post(`/api/v1/payables/${id}/payments`)
      .set(auth(superToken))
      .send({ amount: 65, paidOn: today, method: "CASH" });
    expect(rest.status).toBe(201);
    expect(rest.body.data.status).toBe("PAID");
    expect(rest.body.data.balance).toBe(0);
    expect(rest.body.data.payments).toHaveLength(2);

    const cleared = await request(app)
      .post(`/api/v1/payables/${id}/payments`)
      .set(auth(superToken))
      .send({ amount: 1, paidOn: today });
    expect(cleared.status).toBe(409);
  });

  it("汇总：本期新增应付 = 采购合计，本期已付按付款日，未付余额只算差额", async () => {
    const summary = await request(app)
      .get(`/api/v1/payables/summary?startDate=${today}&endDate=${today}`)
      .set(auth(superToken));
    expect(summary.status).toBe(200);
    const data = summary.body.data;
    // 上面三张单共 125 × 3 = 375 元应付
    expect(data.incurredAmount).toBe(375);
    // 已付：60 + 65（付清单）+ 上一笔无 = 125
    expect(data.paidAmount).toBe(125);
    // 未付余额：第一张 125 未付 + 第二张 125 未付 = 250（第三张已付清）
    expect(data.openBalance).toBe(250);
    expect(data.orderCount).toBe(3);
    expect(data.byStore[0].storeId).toBe(storeId);
    expect(data.byStore[0].incurredAmount).toBe(375);
    expect(data.byStore[0].openBalance).toBe(250);
  });

  it("门店侧一律 403：看应付与登记付款都只归总部", async () => {
    const storeManager = await newActiveEmployee(ROLE_CODES.STORE_MANAGER, storeId);
    const [payable] = await payablesOf(
      (
        await createApprovedPurchase({ supplierName: "权限测试供应商" })
      ).orderNo,
    );
    const list = await request(app).get("/api/v1/payables").set(auth(storeManager));
    expect(list.status).toBe(403);
    const pay = await request(app)
      .post(`/api/v1/payables/${payable!.id}/payments`)
      .set(auth(storeManager))
      .send({ amount: 1, paidOn: today });
    expect(pay.status).toBe(403);
  });
});
