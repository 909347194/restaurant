/**
 * 集成测试：总部职能（财务）「指定门店范围」白名单。
 * 覆盖：白名单生效只读指定店、跨店 403、超管不受限、写入校验（角色/互斥/门店存在）、
 *       改后重新登录即时生效、computeStoreScope 纯函数口径。
 * 跑在真实 PostgreSQL 测试库（restaurant_test）上。
 */
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { ROLE_CODES } from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";
import { computeStoreScope } from "../src/modules/store/store.scope.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";

let superToken = "";
let hqId = "";
let storeAId = "";
let storeBId = "";
/** 白名单仅含 A 店的财务账号 */
let scopedFinanceNo = "";
let scopedFinanceToken = "";
let scopedFinanceId = "";
/** 未配白名单的全店财务（对照） */
let fullFinanceToken = "";

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

async function login(employeeNo: string, password: string): Promise<string> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200) throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data.accessToken as string;
}

let phoneSeq = 0;
function nextPhone(): string {
  return `138${String(Date.now()).slice(-6)}${String(phoneSeq++).padStart(2, "0")}`.slice(0, 11);
}

async function makeEmployee(input: {
  name: string;
  roles: string[];
  storeId?: string;
  scopeStoreIds?: string[];
  salary?: number;
}): Promise<{ no: string; id: string }> {
  const created = await request(app)
    .post("/api/v1/employees")
    .set(auth(superToken))
    .send({
      name: input.name,
      phone: nextPhone(),
      roles: input.roles,
      ...(input.storeId ? { storeId: input.storeId } : {}),
      ...(input.scopeStoreIds ? { scopeStoreIds: input.scopeStoreIds } : {}),
      hireDate: "2026-01-01",
      monthlySalary: input.salary ?? 8000,
      initialPassword: "Init@12345",
    });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return { no: created.body.data.employeeNo as string, id: created.body.data.id as string };
}

/** 首次登录改密后拿业务令牌 */
async function activate(no: string): Promise<string> {
  const first = await login(no, "Init@12345");
  const changed = await request(app)
    .post("/api/v1/auth/change-password")
    .set(auth(first))
    .send({ oldPassword: "Init@12345", newPassword: "Active@123" });
  expect(changed.status).toBe(200);
  return login(no, "Active@123");
}

async function payroll(token: string, query = ""): Promise<{ byStore: Array<{ storeId: string }> }> {
  const res = await request(app).get(`/api/v1/finance/payroll${query}`).set(auth(token));
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data;
}

beforeAll(async () => {
  await pool.query(
    "TRUNCATE TABLE order_items, orders, store_goods, goods_scope, goods, categories, stores, org_closure, org_units, refresh_tokens, employees RESTART IDENTITY CASCADE",
  );
  const hq = await seedHq();
  hqId = hq.id;
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [
    seeded.employeeNo,
  ]);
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
  storeAId = await newStore("FSCOPE_STORE_A", "白名单A店");
  storeBId = await newStore("FSCOPE_STORE_B", "白名单B店");

  // 白名单财务：创建时即指定 A 店，并放一名员工在 A 店供薪资汇总
  const scoped = await makeEmployee({
    name: "范围财务",
    roles: [ROLE_CODES.FINANCE],
    scopeStoreIds: [storeAId],
  });
  scopedFinanceNo = scoped.no;
  scopedFinanceId = scoped.id;
  scopedFinanceToken = await activate(scoped.no);
  await makeEmployee({ name: "A店员工", roles: [ROLE_CODES.STAFF], storeId: storeAId });
  await makeEmployee({ name: "B店员工", roles: [ROLE_CODES.STAFF], storeId: storeBId });

  const full = await makeEmployee({ name: "全店财务", roles: [ROLE_CODES.FINANCE] });
  fullFinanceToken = await activate(full.no);
});

describe("computeStoreScope：财务白名单口径", () => {
  it("财务配白名单 → 仅白名单门店、跨店关闭、只读", async () => {
    const scope = await computeStoreScope({
      roles: [ROLE_CODES.FINANCE],
      scopeStoreIds: [storeAId],
    });
    expect(scope.storeIds).toEqual([storeAId]);
    expect(scope.storeIds).not.toContain(storeBId);
    expect(scope.crossStore).toBe(false);
    expect(scope.dataScopeWritable).toBe(false);
    expect(scope.anchor).toBeNull();
  });

  it("财务无白名单 → 全店只读（兼容旧行为）；超管即使传白名单也全店可写", async () => {
    const fin = await computeStoreScope({ roles: [ROLE_CODES.FINANCE] });
    expect(fin.storeIds).toContain(storeAId);
    expect(fin.storeIds).toContain(storeBId);
    expect(fin.crossStore).toBe(true);
    expect(fin.dataScopeWritable).toBe(false);

    const superScope = await computeStoreScope({
      roles: [ROLE_CODES.SUPER_ADMIN],
      scopeStoreIds: [storeAId],
    });
    expect(superScope.storeIds).toContain(storeBId);
    expect(superScope.dataScopeWritable).toBe(true);
  });
});

describe("财务白名单：实际数据隔离", () => {
  it("白名单财务只看 A 店，报表不含 B 店；指定 B 店 403", async () => {
    const data = await payroll(scopedFinanceToken);
    expect(data.byStore.some((s) => s.storeId === storeAId)).toBe(true);
    expect(data.byStore.some((s) => s.storeId === storeBId)).toBe(false);

    const cross = await request(app)
      .get(`/api/v1/finance/payroll?storeId=${storeBId}`)
      .set(auth(scopedFinanceToken));
    expect(cross.status).toBe(403);
  });

  it("无白名单财务仍看全店（对照组）", async () => {
    const data = await payroll(fullFinanceToken);
    expect(data.byStore.some((s) => s.storeId === storeAId)).toBe(true);
    expect(data.byStore.some((s) => s.storeId === storeBId)).toBe(true);
  });

  it("登录态携带 scopeStoreIds，改白名单后刷新令牌即时生效", async () => {
    const me = await request(app).get("/api/v1/auth/me").set(auth(scopedFinanceToken));
    expect(me.status).toBe(200);
    expect(me.body.data.scopeStoreIds).toEqual([storeAId]);

    // 改为白名单仅含 B 店（财务 + 无归属，合法）
    const updated = await request(app)
      .patch(`/api/v1/employees/${scopedFinanceId}`)
      .set(auth(superToken))
      .send({ scopeStoreIds: [storeBId] });
    expect(updated.status, JSON.stringify(updated.body)).toBe(200);
    expect(updated.body.data.scopeStoreIds).toEqual([storeBId]);

    // 用原令牌重新解析身份：ALS 每次请求查库，立即按新白名单过滤
    const after = await payroll(scopedFinanceToken);
    expect(after.byStore.some((s) => s.storeId === storeBId)).toBe(true);
    expect(after.byStore.some((s) => s.storeId === storeAId)).toBe(false);
  });
});

describe("财务白名单：写入校验", () => {
  it("非财务角色配白名单 → 400", async () => {
    const res = await request(app)
      .post("/api/v1/employees")
      .set(auth(superToken))
      .send({
        name: "违规白名单员工",
        phone: nextPhone(),
        roles: [ROLE_CODES.STAFF],
        storeId: storeAId,
        scopeStoreIds: [storeAId],
        hireDate: "2026-01-01",
        monthlySalary: 8000,
        initialPassword: "Init@12345",
      });
    expect(res.status).toBe(400);
  });

  it("白名单与门店/组织归属互斥 → 400", async () => {
    const res = await request(app)
      .post("/api/v1/employees")
      .set(auth(superToken))
      .send({
        name: "违规互斥财务",
        phone: nextPhone(),
        roles: [ROLE_CODES.FINANCE],
        storeId: storeAId,
        scopeStoreIds: [storeBId],
        hireDate: "2026-01-01",
        monthlySalary: 8000,
        initialPassword: "Init@12345",
      });
    expect(res.status).toBe(400);
  });

  it("白名单含不存在门店 → 400", async () => {
    const res = await request(app)
      .post("/api/v1/employees")
      .set(auth(superToken))
      .send({
        name: "违规门店财务",
        phone: nextPhone(),
        roles: [ROLE_CODES.FINANCE],
        scopeStoreIds: ["00000000-0000-4000-8000-000000000000"],
        hireDate: "2026-01-01",
        monthlySalary: 8000,
        initialPassword: "Init@12345",
      });
    expect(res.status).toBe(400);
  });

  it("清空白名单 → 回到全店只读", async () => {
    const updated = await request(app)
      .patch(`/api/v1/employees/${scopedFinanceId}`)
      .set(auth(superToken))
      .send({ scopeStoreIds: [] });
    expect(updated.status).toBe(200);
    const scope = await computeStoreScope({
      roles: [ROLE_CODES.FINANCE],
      scopeStoreIds: [],
    });
    expect(scope.crossStore).toBe(true);
  });
});

describe("可见门店预览接口：财务白名单", () => {
  it("传白名单预览只列指定店，且跨店关闭/只读；不传则全店", async () => {
    const scoped = await request(app)
      .get(`/api/v1/rbac/scope-preview?role=FINANCE&scopeStoreIds=${storeAId}`)
      .set(auth(superToken));
    expect(scoped.status, JSON.stringify(scoped.body)).toBe(200);
    expect(scoped.body.data.stores.map((s: { id: string }) => s.id)).toEqual([storeAId]);
    expect(scoped.body.data.crossStore).toBe(false);
    expect(scoped.body.data.dataScopeWritable).toBe(false);

    const full = await request(app)
      .get("/api/v1/rbac/scope-preview?role=FINANCE")
      .set(auth(superToken));
    expect(full.status).toBe(200);
    const ids = full.body.data.stores.map((s: { id: string }) => s.id);
    expect(ids).toContain(storeAId);
    expect(ids).toContain(storeBId);
    expect(full.body.data.crossStore).toBe(true);
  });
});
