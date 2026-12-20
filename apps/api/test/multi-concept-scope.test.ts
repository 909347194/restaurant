/**
 * 集成测试：多业态（CONCEPT）数据隔离。
 *
 * 核心断言（对应业务口径）：烤肉事业部经理只能管烤肉店——
 * 火锅店在列表里看不到，详情/报表读不到，下单写入也被 403 拒绝。
 * 老归属（员工挂 storeId）与超管行为不受影响。
 */
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { ROLE_CODES, type RoleCode } from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { als } from "../src/core/context/als.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";
import { computeStoreScope, resolveStoreScope } from "../src/modules/store/store.scope.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";

let superToken = "";
let hqId = "";
let beefConceptId = "";
let hotpotConceptId = "";
let beefStore1Id = "";
let beefStore2Id = "";
let hotpotStore1Id = "";
let beefStoreGoodsId = "";
let hotpotStoreGoodsId = "";
let beefManagerToken = "";
let beefManagerId = "";
let oldManagerToken = "";

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

async function login(employeeNo: string, password: string) {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200) throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data as { accessToken: string; user: { id: string; orgUnitId: string | null } };
}

async function createOrgUnit(
  code: string,
  name: string,
  type: "CONCEPT" | "STORE",
  parentId: string,
): Promise<string> {
  const res = await request(app)
    .post("/api/v1/store/org-units")
    .set(auth(superToken))
    .send({ code, name, type, parentId });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.id as string;
}

async function createStore(orgUnitId: string): Promise<string> {
  const res = await request(app).post("/api/v1/store/stores").set(auth(superToken)).send({ orgUnitId });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.id as string;
}

/** 建员工 → 首次登录改初始密码 → 用新密码登录，拿到可访问业务接口的令牌。 */
async function newActiveEmployee(input: {
  name: string;
  roles: RoleCode[];
  storeId?: string;
  orgUnitId?: string;
  initialPassword: string;
  newPassword: string;
}): Promise<{ token: string; employeeNo: string; id: string }> {
  const phone = `137${String(Date.now()).slice(-7)}${Math.floor(Math.random() * 10)}`;
  const created = await request(app)
    .post("/api/v1/employees")
    .set(auth(superToken))
    .send({
      name: input.name,
      phone,
      roles: input.roles,
      ...(input.storeId ? { storeId: input.storeId } : {}),
      ...(input.orgUnitId ? { orgUnitId: input.orgUnitId } : {}),
      hireDate: "2026-01-01",
      monthlySalary: 8000,
      initialPassword: input.initialPassword,
    });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const employeeNo = created.body.data.employeeNo as string;

  const first = await login(employeeNo, input.initialPassword);
  const changed = await request(app)
    .post("/api/v1/auth/change-password")
    .set(auth(first.accessToken))
    .send({ oldPassword: input.initialPassword, newPassword: input.newPassword });
  expect(changed.status, JSON.stringify(changed.body)).toBe(200);
  const logged = await login(employeeNo, input.newPassword);
  return { token: logged.accessToken, employeeNo, id: logged.user.id };
}

beforeAll(async () => {
  await pool.query(
    "TRUNCATE TABLE order_items, orders, store_goods, goods_scope, goods, dining_tables, stores, org_closure, org_units, refresh_tokens, employees RESTART IDENTITY CASCADE",
  );
  const hq = await seedHq();
  hqId = hq.id;
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [
    seeded.employeeNo,
  ]);
  superToken = (await login(seeded.employeeNo, SUPER_PASSWORD)).accessToken;

  // HQ ─ 烤肉业态 ─ (烤肉一店 / 烤肉二店)
  //    └ 火锅业态 ─ 火锅一店
  beefConceptId = await createOrgUnit("CONCEPT_BBQ", "烤肉事业部", "CONCEPT", hqId);
  hotpotConceptId = await createOrgUnit("CONCEPT_HOTPOT", "火锅事业部", "CONCEPT", hqId);
  const beefUnit1 = await createOrgUnit("STORE_BBQ1", "烤肉一店", "STORE", beefConceptId);
  const beefUnit2 = await createOrgUnit("STORE_BBQ2", "烤肉二店", "STORE", beefConceptId);
  const hotpotUnit1 = await createOrgUnit("STORE_HP1", "火锅一店", "STORE", hotpotConceptId);
  beefStore1Id = await createStore(beefUnit1);
  beefStore2Id = await createStore(beefUnit2);
  hotpotStore1Id = await createStore(hotpotUnit1);

  // 一门共享商品，两个业态门店都上架，用于验证跨店下单被拒
  const g = await request(app)
    .post("/api/v1/store/goods")
    .set(auth(superToken))
    .send({
      code: "MC_GOODS",
      name: "多业态测试菜",
      pricingType: "FIXED",
      unit: "份",
      guidePrice: 30,
      minPrice: 25,
      maxPrice: 35,
    });
  expect(g.status).toBe(201);
  const goodsId = g.body.data.id as string;
  for (const [storeId, key] of [
    [beefStore1Id, "beef"],
    [hotpotStore1Id, "hotpot"],
  ] as const) {
    const sg = await request(app)
      .post(`/api/v1/store/stores/${storeId}/goods`)
      .set(auth(superToken))
      .send({ goodsId, price: 30 });
    expect(sg.status, JSON.stringify(sg.body)).toBe(201);
    if (key === "beef") beefStoreGoodsId = sg.body.data.id as string;
    else hotpotStoreGoodsId = sg.body.data.id as string;
  }

  // 烤肉经理：挂业态节点，不挂具体门店
  const beefManager = await newActiveEmployee({
    name: "烤肉事业部经理",
    roles: [ROLE_CODES.STORE_MANAGER],
    orgUnitId: beefConceptId,
    initialPassword: "BeefMgr@123",
    newPassword: "NewBeef@123",
  });
  beefManagerToken = beefManager.token;
  beefManagerId = beefManager.id;

  // 老店长：挂具体门店，行为应与改造前一致
  oldManagerToken = (
    await newActiveEmployee({
      name: "烤肉一店店长",
      roles: [ROLE_CODES.STORE_MANAGER],
      storeId: beefStore1Id,
      initialPassword: "OldMgr@123",
      newPassword: "NewOld@123",
    })
  ).token;
});

describe("多业态数据隔离：烤肉经理 vs 火锅店", () => {
  it("登录身份携带 orgUnitId（/auth/login 与 /auth/me 口径一致）", async () => {
    const res = await request(app).get("/api/v1/auth/me").set(auth(beefManagerToken));
    expect(res.status).toBe(200);
    expect(res.body.data.orgUnitId).toBe(beefConceptId);
    expect(res.body.data.storeId).toBeNull();
  });

  it("resolveStoreScope 按挂点子树解析：含烤肉两店，绝不含火锅店", async () => {
    const scope = await als.run(
      {
        requestId: "test",
        userId: beefManagerId,
        identityType: "employee",
        orgUnitId: beefConceptId,
        roles: [ROLE_CODES.STORE_MANAGER],
      },
      () => resolveStoreScope(),
    );
    expect(scope.storeIds).toEqual(expect.arrayContaining([beefStore1Id, beefStore2Id]));
    expect(scope.storeIds).not.toContain(hotpotStore1Id);
    expect(scope.crossStore).toBe(false);
    expect(scope.dataScopeWritable).toBe(true);
    expect(scope.anchor).toEqual({
      orgUnitId: beefConceptId,
      type: "CONCEPT",
      status: "ACTIVE",
    });
  });

  it("门店列表只出现烤肉两店，火锅店完全不可见（连读都不给）", async () => {
    const res = await request(app).get("/api/v1/store/stores").set(auth(beefManagerToken));
    expect(res.status).toBe(200);
    const ids = (res.body.data as Array<{ id: string }>).map((s) => s.id);
    expect(ids).toEqual(expect.arrayContaining([beefStore1Id, beefStore2Id]));
    expect(ids).not.toContain(hotpotStore1Id);
  });

  it("直接读火锅店详情 / 菜品 / 报表均被 403 拒绝", async () => {
    expect((await request(app).get(`/api/v1/store/stores/${hotpotStore1Id}`).set(auth(beefManagerToken))).status).toBe(403);
    expect((await request(app).get(`/api/v1/store/stores/${hotpotStore1Id}/goods`).set(auth(beefManagerToken))).status).toBe(403);
    expect((await request(app).get(`/api/v1/reports/sales?storeId=${hotpotStore1Id}`).set(auth(beefManagerToken))).status).toBe(403);
  });

  it("写入隔离：往火锅店下单被 403，往烤肉店下单正常", async () => {
    const denied = await request(app)
      .post("/api/v1/orders")
      .set(auth(beefManagerToken))
      .send({ storeId: hotpotStore1Id, tableNo: "H01", items: [{ storeGoodsId: hotpotStoreGoodsId, quantity: 1 }] });
    expect(denied.status, JSON.stringify(denied.body)).toBe(403);

    const allowed = await request(app)
      .post("/api/v1/orders")
      .set(auth(beefManagerToken))
      .send({ storeId: beefStore1Id, tableNo: "B01", items: [{ storeGoodsId: beefStoreGoodsId, quantity: 1 }] });
    expect(allowed.status, JSON.stringify(allowed.body)).toBe(201);
  });

  it("老归属不受影响：挂 storeId 的店长仍只看到自己一店", async () => {
    const res = await request(app).get("/api/v1/store/stores").set(auth(oldManagerToken));
    expect(res.status).toBe(200);
    const ids = (res.body.data as Array<{ id: string }>).map((s) => s.id);
    expect(ids).toEqual([beefStore1Id]);
  });

  it("超管仍可见全部门店", async () => {
    const res = await request(app).get("/api/v1/store/stores").set(auth(superToken));
    expect(res.status).toBe(200);
    const ids = (res.body.data as Array<{ id: string }>).map((s) => s.id);
    expect(ids).toEqual(expect.arrayContaining([beefStore1Id, beefStore2Id, hotpotStore1Id]));
  });
});

describe("归属配置写入口防线", () => {
  const phone = () => `136${String(Date.now()).slice(-7)}${Math.floor(Math.random() * 10)}`;
  const base = {
    roles: [ROLE_CODES.STORE_MANAGER],
    hireDate: "2026-01-01",
    monthlySalary: 8000,
    initialPassword: "Guard@12345",
  };

  it("矛盾归属被拒：storeId 属烤肉、orgUnitId 挂火锅 → 400", async () => {
    const res = await request(app)
      .post("/api/v1/employees")
      .set(auth(superToken))
      .send({ ...base, name: "矛盾归属", phone: phone(), storeId: beefStore1Id, orgUnitId: hotpotConceptId });
    expect(res.status, JSON.stringify(res.body)).toBe(400);
  });

  it("总部节点不能作为员工归属 → 400（防越权全店）", async () => {
    const res = await request(app)
      .post("/api/v1/employees")
      .set(auth(superToken))
      .send({ ...base, name: "挂总部", phone: phone(), orgUnitId: hqId });
    expect(res.status, JSON.stringify(res.body)).toBe(400);
  });

  it("组织节点不存在 → 404（杜绝悬空归属）", async () => {
    const res = await request(app)
      .post("/api/v1/employees")
      .set(auth(superToken))
      .send({
        ...base,
        name: "悬空归属",
        phone: phone(),
        orgUnitId: "00000000-0000-4000-8000-000000000000",
      });
    expect(res.status, JSON.stringify(res.body)).toBe(404);
  });
});

describe("可见门店预览（配置页与真实鉴权同源）", () => {
  it("computeStoreScope 显式记录授权挂点层级", async () => {
    const scope = await computeStoreScope({
      roles: [ROLE_CODES.STORE_MANAGER],
      orgUnitId: beefConceptId,
    });
    expect(scope.anchor).toEqual({
      orgUnitId: beefConceptId,
      type: "CONCEPT",
      status: "ACTIVE",
    });
  });

  async function preview(role: RoleCode, orgUnitId?: string) {
    const qs = new URLSearchParams({ role });
    if (orgUnitId) qs.set("orgUnitId", orgUnitId);
    const res = await request(app).get(`/api/v1/rbac/scope-preview?${qs.toString()}`).set(auth(superToken));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as {
      anchor: { name: string; type: string; orgUnitId: string } | null;
      stores: Array<{ id: string; name: string }>;
      crossStore: boolean;
      dataScopeWritable: boolean;
    };
  }

  it("按业态挂点预览：烤肉节点只见烤肉两店，火锅节点只见火锅一店", async () => {
    const beef = await preview(ROLE_CODES.STORE_MANAGER, beefConceptId);
    expect(beef.anchor?.name).toBe("烤肉事业部");
    expect(beef.anchor?.type).toBe("CONCEPT");
    expect(beef.stores.map((s) => s.id).sort()).toEqual([beefStore1Id, beefStore2Id].sort());

    const hotpot = await preview(ROLE_CODES.STORE_MANAGER, hotpotConceptId);
    expect(hotpot.anchor?.name).toBe("火锅事业部");
    expect(hotpot.stores.map((s) => s.id)).toEqual([hotpotStore1Id]);
  });

  it("全局角色全店且不按挂点限制；无归属普通角色零范围", async () => {
    const admin = await preview(ROLE_CODES.SUPER_ADMIN);
    expect(admin.anchor).toBeNull();
    expect(admin.crossStore).toBe(true);
    expect(admin.dataScopeWritable).toBe(true);
    expect(admin.stores.map((s) => s.id)).toEqual(
      expect.arrayContaining([beefStore1Id, beefStore2Id, hotpotStore1Id]),
    );

    const none = await preview(ROLE_CODES.STORE_MANAGER);
    expect(none.stores).toEqual([]);
    expect(none.anchor).toBeNull();
    expect(none.dataScopeWritable).toBe(false);
  });
});
