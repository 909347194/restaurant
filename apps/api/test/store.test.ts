/**
 * 集成测试：组织树（方案 C）+ 门店 + 品牌菜品库 + 门店菜品改价/上下架。
 * 跑在真实 PostgreSQL 测试库（restaurant_test）上。
 */
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { ERROR_CODES, HQ_UNIT_CODE, ROLE_CODES } from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";
import { employeeRepo } from "../src/modules/employee/employee.repo.js";
import { hashPassword } from "../src/core/auth/password.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
let superEmployeeNo = "";
let superToken = "";

interface LoggedIn {
  token: string;
  employeeNo: string;
}
async function login(employeeNo: string, password: string): Promise<LoggedIn> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200) throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
  return { token: res.body.data.accessToken as string, employeeNo };
}
function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

let regionId = "";
let storeAId = "";
let storeBId = "";
let storeAUnitId = "";
let storeBUnitId = "";
let hqId = "";

async function createStoreUnder(orgUnitId: string, suffix: string) {
  const res = await request(app)
    .post("/api/v1/store/stores")
    .set(auth(superToken))
    .send({ orgUnitId });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}

beforeAll(async () => {
  await pool.query(
    "TRUNCATE TABLE store_dishes, dishes, stores, org_closure, org_units, refresh_tokens, employees RESTART IDENTITY CASCADE",
  );
  const hq = await seedHq();
  hqId = hq.id;
  const seeded = await seedSuperAdmin();
  superEmployeeNo = seeded.employeeNo;
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [
    superEmployeeNo,
  ]);
  superToken = (await login(superEmployeeNo, SUPER_PASSWORD)).token;

  // 建一条区域 + 两家门店（直接经 API，验证组织树写路径）
  const region = await request(app)
    .post("/api/v1/store/org-units")
    .set(auth(superToken))
    .send({ code: "REGION_EAST", name: "华东区域", type: "REGION", parentId: hqId });
  expect(region.status).toBe(201);
  regionId = region.body.data.id as string;

  const storeAUnit = await request(app)
    .post("/api/v1/store/org-units")
    .set(auth(superToken))
    .send({ code: "STORE_A", name: "上海一店", type: "STORE", parentId: regionId });
  expect(storeAUnit.status).toBe(201);
  storeAUnitId = storeAUnit.body.data.id as string;
  storeAId = await createStoreUnder(storeAUnitId, "A");

  const storeBUnit = await request(app)
    .post("/api/v1/store/org-units")
    .set(auth(superToken))
    .send({ code: "STORE_B", name: "上海二店", type: "STORE", parentId: regionId });
  expect(storeBUnit.status).toBe(201);
  storeBUnitId = storeBUnit.body.data.id as string;
  storeBId = await createStoreUnder(storeBUnitId, "B");
});

describe("组织树（方案 C）", () => {
  it("总部是唯一根节点，不可经 API 再建 HQ", async () => {
    const list = await request(app).get("/api/v1/store/org-units").set(auth(superToken));
    expect(list.status).toBe(200);
    const hqs = (list.body.data as Array<{ code: string }>).filter((u) => u.code === HQ_UNIT_CODE);
    expect(hqs).toHaveLength(1);

    const dup = await request(app)
      .post("/api/v1/store/org-units")
      .set(auth(superToken))
      .send({ code: "HQ2", name: "假总部", type: "HQ", parentId: hqId });
    expect(dup.status).toBe(400);
  });

  it("闭包表：配置时递归展开，请求时 O(1) 取子树（含自身）", async () => {
    const hqTree = await request(app)
      .get(`/api/v1/store/org-units/${hqId}/subtree`)
      .set(auth(superToken));
    expect(hqTree.status).toBe(200);
    // 总部 + 华东 + 两家门店 = 4 个节点
    expect(hqTree.body.data.descendantIds).toHaveLength(4);
    expect(hqTree.body.data.descendantIds).toEqual(
      expect.arrayContaining([hqId, regionId, storeAUnitId, storeBUnitId]),
    );

    const regionTree = await request(app)
      .get(`/api/v1/store/org-units/${regionId}/subtree`)
      .set(auth(superToken));
    // 区域 + 两家门店 = 3 个节点
    expect(regionTree.body.data.descendantIds).toHaveLength(3);
  });

  it("组织树编码唯一，重复返回 409", async () => {
    const dup = await request(app)
      .post("/api/v1/store/org-units")
      .set(auth(superToken))
      .send({ code: "STORE_A", name: "重复编码", type: "STORE", parentId: regionId });
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe(ERROR_CODES.CONFLICT);
  });
});

describe("门店", () => {
  it("超管可见全部门店；组织单元重复绑定门店返回 409", async () => {
    const list = await request(app).get("/api/v1/store/stores").set(auth(superToken));
    expect(list.status).toBe(200);
    expect(list.body.data.length).toBeGreaterThanOrEqual(2);

    const storeUnitId = (await pool.query("select org_unit_id from stores where id = $1", [storeAId]))
      .rows[0].org_unit_id as string;
    const dup = await request(app)
      .post("/api/v1/store/stores")
      .set(auth(superToken))
      .send({ orgUnitId: storeUnitId });
    expect(dup.status).toBe(409);
  });

  it("非门店职能线（总部超管以外的角色）无门店归属时可见集合为空", async () => {
    // 建一个只有 STAFF 角色、无门店归属的员工（模拟总部职能线但非超管/财务）
    const noStore = await request(app)
      .post("/api/v1/employees")
      .set(auth(superToken))
      .send({
        name: "总部 Staff",
        phone: "13700009991",
        roles: [ROLE_CODES.STAFF],
        hireDate: "2026-12-19",
        monthlySalary: 3000,
        initialPassword: "Staff@123456",
      });
    expect(noStore.status).toBe(201);
    const staff = await login(noStore.body.data.employeeNo, "Staff@123456");
    await request(app)
      .post("/api/v1/auth/change-password")
      .set(auth(staff.token))
      .send({ oldPassword: "Staff@123456", newPassword: "Changed@123456" });
    const staff2 = await login(noStore.body.data.employeeNo, "Changed@123456");

    const list = await request(app).get("/api/v1/store/stores").set(auth(staff2.token));
    expect(list.status).toBe(200);
    expect(list.body.data).toEqual([]);
  });
});

describe("品牌菜品库（总部维护）", () => {
  let dishId = "";

  it("超管建菜品：指导价须落在 [下限, 上限] 内", async () => {
    const bad = await request(app)
      .post("/api/v1/store/dishes")
      .set(auth(superToken))
      .send({
        code: "DISH_BAD",
        name: "范围错误",
        guidePrice: 10,
        minPrice: 20,
        maxPrice: 30,
      });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe(ERROR_CODES.VALIDATION_FAILED);

    const good = await request(app)
      .post("/api/v1/store/dishes")
      .set(auth(superToken))
      .send({
        code: "DISH_NOODLE",
        name: "牛肉面",
        category: "主食",
        guidePrice: 28,
        minPrice: 20,
        maxPrice: 35,
      });
    expect(good.status).toBe(201);
    dishId = good.body.data.id as string;
    expect(good.body.data.guidePrice).toBe(28);
  });

  it("非超管不可建菜品（403）", async () => {
    const staff = await login((await pool.query("select employee_no from employees where name='总部 Staff'")).rows[0].employee_no, "Changed@123456");
    const res = await request(app)
      .post("/api/v1/store/dishes")
      .set(auth(staff.token))
      .send({ code: "X", name: "X", guidePrice: 1, minPrice: 1, maxPrice: 2 });
    expect(res.status).toBe(403);
  });

  it("门店上架菜品：价格默认取指导价；改价超范围被拒；在售列表带价格", async () => {
    const add = await request(app)
      .post(`/api/v1/store/stores/${storeAId}/dishes`)
      .set(auth(superToken))
      .send({ dishId });
    expect(add.status).toBe(201);
    expect(add.body.data.price).toBe(28);
    const storeDishId = add.body.data.id as string;

    const outOfRange = await request(app)
      .patch(`/api/v1/store/stores/${storeAId}/dishes/${storeDishId}`)
      .set(auth(superToken))
      .send({ price: 99 });
    expect(outOfRange.status).toBe(400);
    expect(outOfRange.body.message).toContain("价格范围");

    const inRange = await request(app)
      .patch(`/api/v1/store/stores/${storeAId}/dishes/${storeDishId}`)
      .set(auth(superToken))
      .send({ price: 30, status: "ON_SALE" });
    expect(inRange.status).toBe(200);
    expect(inRange.body.data.price).toBe(30);

    const list = await request(app)
      .get(`/api/v1/store/stores/${storeAId}/dishes`)
      .set(auth(superToken));
    expect(list.status).toBe(200);
    expect(list.body.data.list).toEqual(
      expect.arrayContaining([expect.objectContaining({ dishId, price: 30, status: "ON_SALE" })]),
    );
  });

  it("品牌层可独立调整价格范围（不受门店历史售价影响），且范围非法时拒绝", async () => {
    // 收窄范围到 [18, 29]：门店历史价 30 虽超出，但品牌层调整自身范围应当被允许
    const narrow = await request(app)
      .patch(`/api/v1/store/dishes/${dishId}`)
      .set(auth(superToken))
      .send({ minPrice: 18, maxPrice: 29, guidePrice: 25 });
    expect(narrow.status).toBe(200);
    expect(narrow.body.data.maxPrice).toBe(29);

    // 反向：下限大于指导价的非法范围应被拒
    const invalid = await request(app)
      .patch(`/api/v1/store/dishes/${dishId}`)
      .set(auth(superToken))
      .send({ guidePrice: 10 }); // 下限 18 > 指导价 10
    expect(invalid.status).toBe(400);
    expect(invalid.body.code).toBe(ERROR_CODES.VALIDATION_FAILED);
  });
});
