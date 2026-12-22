/**
 * 集成测试：组织树（方案 C）+ 门店 + 品牌商品库 + 门店商品改价/上下架。
 * 跑在真实 PostgreSQL 测试库（restaurant_test）上。
 */
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { ERROR_CODES, HQ_UNIT_CODE, ROLE_CODES } from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
let superEmployeeNo = "";
let superToken = "";

interface LoggedIn {
  token: string;
  employeeNo: string;
}
async function login(
  employeeNo: string,
  password: string,
  client?: "web" | "desktop-cashier",
): Promise<LoggedIn> {
  // client=desktop-cashier 模拟收银台桌面端登录会话（门店菜品写接口的来源硬拦认这个标记）
  const res = await request(app)
    .post("/api/v1/auth/login")
    .send({ employeeNo, password, ...(client ? { client } : {}) });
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

async function createStoreUnder(orgUnitId: string) {
  const res = await request(app)
    .post("/api/v1/store/stores")
    .set(auth(superToken))
    .send({ orgUnitId });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}

beforeAll(async () => {
  await pool.query(
    "TRUNCATE TABLE store_goods, goods_scope, goods, categories, stores, org_closure, org_units, refresh_tokens, employees RESTART IDENTITY CASCADE",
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
  storeAId = await createStoreUnder(storeAUnitId);

  const storeBUnit = await request(app)
    .post("/api/v1/store/org-units")
    .set(auth(superToken))
    .send({ code: "STORE_B", name: "上海二店", type: "STORE", parentId: regionId });
  expect(storeBUnit.status).toBe(201);
  storeBUnitId = storeBUnit.body.data.id as string;
  storeBId = await createStoreUnder(storeBUnitId);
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

  it("门店职能员工必须归属具体门店；归属后仅见本店；非超管不可建商品", async () => {
    // 门店角色悬空 → 400，避免建出一个没有任何门店范围的不可用账户
    const noStore = await request(app)
      .post("/api/v1/employees")
      .set(auth(superToken))
      .send({
        name: "悬空 Staff",
        phone: "13700009990",
        roles: [ROLE_CODES.STAFF],
        hireDate: "2026-12-19",
        monthlySalary: 3000,
        initialPassword: "Staff@123456",
      });
    expect(noStore.status).toBe(400);
    expect(noStore.body.code).toBe(ERROR_CODES.VALIDATION_FAILED);
    expect(noStore.body.message).toContain("必须归属具体门店");

    // 总部职能（财务/超管）不能绑定门店；总部与门店角色不能混配
    const financeWithStore = await request(app)
      .post("/api/v1/employees")
      .set(auth(superToken))
      .send({
        name: "越界财务",
        phone: "13700009992",
        roles: [ROLE_CODES.FINANCE],
        storeId: storeAId,
        hireDate: "2026-12-19",
        monthlySalary: 3000,
        initialPassword: "Finance@123456",
      });
    expect(financeWithStore.status).toBe(400);
    expect(financeWithStore.body.message).toContain("总部职能员工不绑定");

    const mixed = await request(app)
      .post("/api/v1/employees")
      .set(auth(superToken))
      .send({
        name: "混配角色",
        phone: "13700009993",
        roles: [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.STAFF],
        storeId: storeAId,
        hireDate: "2026-12-19",
        monthlySalary: 3000,
        initialPassword: "Mixed@123456",
      });
    expect(mixed.status).toBe(400);
    expect(mixed.body.message).toContain("不能同时分配");

    // 归属上海一店后只可见本店
    const assigned = await request(app)
      .post("/api/v1/employees")
      .set(auth(superToken))
      .send({
        name: "门店 Staff",
        phone: "13700009991",
        roles: [ROLE_CODES.STAFF],
        storeId: storeAId,
        hireDate: "2026-12-19",
        monthlySalary: 3000,
        initialPassword: "Staff@123456",
      });
    expect(assigned.status).toBe(201);
    const staff = await login(assigned.body.data.employeeNo, "Staff@123456");
    await request(app)
      .post("/api/v1/auth/change-password")
      .set(auth(staff.token))
      .send({ oldPassword: "Staff@123456", newPassword: "Changed@123456" });
    const staff2 = await login(assigned.body.data.employeeNo, "Changed@123456");

    const list = await request(app).get("/api/v1/store/stores").set(auth(staff2.token));
    expect(list.status).toBe(200);
    expect(list.body.data.map((s: { id: string }) => s.id)).toEqual([storeAId]);
  });

  it("一站式新建门店 + 改名同步组织树 + 支持固话；普通员工不可改门店档案", async () => {
    const created = await request(app)
      .post("/api/v1/store/stores")
      .set(auth(superToken))
      .send({
        name: "杭州烤肉店",
        code: "STORE_HZ",
        parentId: hqId,
        phone: "0571-88886666",
        address: "杭州市西湖区",
        businessHours: "11:00-23:00",
        kitchenPrintTiming: "ON_ORDER",
      });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ name: "杭州烤肉店", phone: "0571-88886666" });
    const newStoreId = created.body.data.id as string;

    const dupCode = await request(app)
      .post("/api/v1/store/stores")
      .set(auth(superToken))
      .send({ name: "重复编码店", code: "STORE_HZ", parentId: hqId });
    expect(dupCode.status).toBe(409);

    const renamed = await request(app)
      .patch(`/api/v1/store/stores/${newStoreId}`)
      .set(auth(superToken))
      .send({ name: "杭州烤肉旗舰店", address: "杭州市西湖区文三路 1 号" });
    expect(renamed.status).toBe(200);
    expect(renamed.body.data.name).toBe("杭州烤肉旗舰店");

    const org = await request(app).get("/api/v1/store/org-units").set(auth(superToken));
    const hzUnit = (org.body.data as Array<{ code: string; name: string }>).find((u) => u.code === "STORE_HZ");
    expect(hzUnit?.name).toBe("杭州烤肉旗舰店");

    const staff = await login((await pool.query("select employee_no from employees where name='门店 Staff'")).rows[0].employee_no, "Changed@123456");
    const forbidden = await request(app)
      .patch(`/api/v1/store/stores/${storeAId}`)
      .set(auth(staff.token))
      .send({ name: "员工越界改名" });
    expect(forbidden.status).toBe(403);
  });
});

describe("品牌商品库（总部维护）", () => {
  let goodsId = "";

  it("超管建商品：指导价须落在 [下限, 上限] 内", async () => {
    const bad = await request(app)
      .post("/api/v1/store/goods")
      .set(auth(superToken))
      .send({
        code: "GOODS_BAD",
        name: "范围错误",
        guidePrice: 10,
        minPrice: 20,
        maxPrice: 30,
      });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe(ERROR_CODES.VALIDATION_FAILED);

    const good = await request(app)
      .post("/api/v1/store/goods")
      .set(auth(superToken))
      .send({
        code: "GOODS_NOODLE",
        name: "牛肉面",
        category: "主食",
        guidePrice: 28,
        minPrice: 20,
        maxPrice: 35,
      });
    expect(good.status).toBe(201);
    goodsId = good.body.data.id as string;
    expect(good.body.data.guidePrice).toBe(28);
  });

  it("非超管不可建商品（403）", async () => {
    const staff = await login((await pool.query("select employee_no from employees where name='门店 Staff'")).rows[0].employee_no, "Changed@123456");
    const res = await request(app)
      .post("/api/v1/store/goods")
      .set(auth(staff.token))
      .send({ code: "X", name: "X", guidePrice: 1, minPrice: 1, maxPrice: 2 });
    expect(res.status).toBe(403);
  });

  it("门店上架商品：价格默认取指导价；改价超范围被拒；在售列表带价格", async () => {
    const add = await request(app)
      .post(`/api/v1/store/stores/${storeAId}/goods`)
      .set(auth(superToken))
      .send({ goodsId });
    expect(add.status).toBe(201);
    expect(add.body.data.price).toBe(28);
    const storeGoodsId = add.body.data.id as string;

    const outOfRange = await request(app)
      .patch(`/api/v1/store/stores/${storeAId}/goods/${storeGoodsId}`)
      .set(auth(superToken))
      .send({ price: 99 });
    expect(outOfRange.status).toBe(400);
    expect(outOfRange.body.message).toContain("价格范围");

    const inRange = await request(app)
      .patch(`/api/v1/store/stores/${storeAId}/goods/${storeGoodsId}`)
      .set(auth(superToken))
      .send({ price: 30, status: "ON_SALE" });
    expect(inRange.status).toBe(200);
    expect(inRange.body.data.price).toBe(30);

    const list = await request(app)
      .get(`/api/v1/store/stores/${storeAId}/goods`)
      .set(auth(superToken));
    expect(list.status).toBe(200);
    expect(list.body.data.list).toEqual(
      expect.arrayContaining([expect.objectContaining({ goodsId, price: 30, status: "ON_SALE" })]),
    );
  });

  it("品牌层可独立调整价格范围（不受门店历史售价影响），且范围非法时拒绝", async () => {
    // 收窄范围到 [18, 29]：门店历史价 30 虽超出，但品牌层调整自身范围应当被允许
    const narrow = await request(app)
      .patch(`/api/v1/store/goods/${goodsId}`)
      .set(auth(superToken))
      .send({ minPrice: 18, maxPrice: 29, guidePrice: 25 });
    expect(narrow.status).toBe(200);
    expect(narrow.body.data.maxPrice).toBe(29);

    // 反向：下限大于指导价的非法范围应被拒
    const invalid = await request(app)
      .patch(`/api/v1/store/goods/${goodsId}`)
      .set(auth(superToken))
      .send({ guidePrice: 10 }); // 下限 18 > 指导价 10
    expect(invalid.status).toBe(400);
    expect(invalid.body.code).toBe(ERROR_CODES.VALIDATION_FAILED);
  });

  it("默认全网可见：available 只返回本店可见且尚未上架的菜", async () => {
    // GOODS_NOODLE 已上架 storeA，未上架 storeB
    const resB = await request(app)
      .get(`/api/v1/store/stores/${storeBId}/available-goods`)
      .set(auth(superToken));
    expect(resB.status).toBe(200);
    expect((resB.body.data.list as Array<{ id: string }>).map((d) => d.id)).toContain(goodsId);

    const resA = await request(app)
      .get(`/api/v1/store/stores/${storeAId}/available-goods`)
      .set(auth(superToken));
    expect((resA.body.data.list as Array<{ id: string }>).map((d) => d.id)).not.toContain(goodsId);
  });

  it("PARTIAL 白名单：未授权门店看不到也不能上架，授权后可见可上架", async () => {
    const created = await request(app)
      .post("/api/v1/store/goods")
      .set(auth(superToken))
      .send({ code: "GOODS_SPECIAL", name: "招牌硬菜", guidePrice: 88, minPrice: 80, maxPrice: 99 });
    expect(created.status).toBe(201);
    const specialId = created.body.data.id as string;
    expect(created.body.data.distributionScope).toBe("ALL");

    // 新建一律 ALL；要走白名单必须显式进分发入口设置 PARTIAL（此时零授权）
    const toPartial = await request(app)
      .put(`/api/v1/store/goods/${specialId}/scopes`)
      .set(auth(superToken))
      .send({ distributionScope: "PARTIAL", orgUnitIds: [] });
    expect(toPartial.status).toBe(200);

    // PARTIAL + 零授权：两家店都看不到
    const beforeB = await request(app)
      .get(`/api/v1/store/stores/${storeBId}/available-goods`)
      .set(auth(superToken));
    expect((beforeB.body.data.list as Array<{ id: string }>).map((d) => d.id)).not.toContain(specialId);

    const denied = await request(app)
      .post(`/api/v1/store/stores/${storeBId}/goods`)
      .set(auth(superToken))
      .send({ goodsId: specialId });
    expect(denied.status).toBe(403);

    // 只授权 storeA 所属组织节点
    const scoped = await request(app)
      .put(`/api/v1/store/goods/${specialId}/scopes`)
      .set(auth(superToken))
      .send({ distributionScope: "PARTIAL", orgUnitIds: [storeAUnitId] });
    expect(scoped.status).toBe(200);
    expect(scoped.body.data.scopes).toHaveLength(1);

    const afterA = await request(app)
      .get(`/api/v1/store/stores/${storeAId}/available-goods`)
      .set(auth(superToken));
    expect((afterA.body.data.list as Array<{ id: string }>).map((d) => d.id)).toContain(specialId);
    const afterB = await request(app)
      .get(`/api/v1/store/stores/${storeBId}/available-goods`)
      .set(auth(superToken));
    expect((afterB.body.data.list as Array<{ id: string }>).map((d) => d.id)).not.toContain(specialId);

    const ok = await request(app)
      .post(`/api/v1/store/stores/${storeAId}/goods`)
      .set(auth(superToken))
      .send({ goodsId: specialId });
    expect(ok.status).toBe(201);
  });

  it("区域授权经闭包继承覆盖区域内所有门店；切回全网时清空授权", async () => {
    const created = await request(app)
      .post("/api/v1/store/goods")
      .set(auth(superToken))
      .send({ code: "GOODS_REGION", name: "区域特供菜", guidePrice: 38, minPrice: 30, maxPrice: 45 });
    expect(created.status).toBe(201);
    const id = created.body.data.id as string;

    const scoped = await request(app)
      .put(`/api/v1/store/goods/${id}/scopes`)
      .set(auth(superToken))
      .send({ distributionScope: "PARTIAL", orgUnitIds: [regionId] });
    expect(scoped.status).toBe(200);

    // 区域下两家店都继承到授权
    for (const storeId of [storeAId, storeBId]) {
      const res = await request(app)
        .get(`/api/v1/store/stores/${storeId}/available-goods`)
        .set(auth(superToken));
      expect((res.body.data.list as Array<{ id: string }>).map((d) => d.id)).toContain(id);
    }

    // 总部节点不可作为授权节点（总部=全网，语义含混）
    const badHq = await request(app)
      .put(`/api/v1/store/goods/${id}/scopes`)
      .set(auth(superToken))
      .send({ distributionScope: "PARTIAL", orgUnitIds: [hqId] });
    expect(badHq.status).toBe(400);

    // 切回全网：即使传了节点也强制清空，避免残留授权误生效
    const backToAll = await request(app)
      .put(`/api/v1/store/goods/${id}/scopes`)
      .set(auth(superToken))
      .send({ distributionScope: "ALL", orgUnitIds: [regionId] });
    expect(backToAll.status).toBe(200);
    expect(backToAll.body.data.distributionScope).toBe("ALL");
    expect(backToAll.body.data.scopes).toHaveLength(0);
  });

  it("总部调价范围后，门店历史越界价带 priceOutOfRange 标记（不强制改写）", async () => {
    // 前面已把 GOODS_NOODLE 范围收窄到 [18,29]，而 storeA 历史售价为 30
    const res = await request(app)
      .get(`/api/v1/store/stores/${storeAId}/goods`)
      .set(auth(superToken));
    expect(res.status).toBe(200);
    const row = (res.body.data.list as Array<{ goodsId: string; price: number; priceOutOfRange: boolean }>)
      .find((r) => r.goodsId === goodsId);
    expect(row).toBeDefined();
    expect(row!.price).toBe(30);
    expect(row!.priceOutOfRange).toBe(true);
  });

  it("品牌层停用商品：门店在售记录自动下架，且不再出现在可上架列表", async () => {
    const off = await request(app)
      .patch(`/api/v1/store/goods/${goodsId}`)
      .set(auth(superToken))
      .send({ status: "DISABLED" });
    expect(off.status).toBe(200);

    const list = await request(app)
      .get(`/api/v1/store/stores/${storeAId}/goods`)
      .set(auth(superToken));
    const row = (list.body.data.list as Array<{ goodsId: string; status: string }>)
      .find((r) => r.goodsId === goodsId);
    expect(row?.status).toBe("OFF_SALE");

    const available = await request(app)
      .get(`/api/v1/store/stores/${storeBId}/available-goods`)
      .set(auth(superToken));
    expect((available.body.data.list as Array<{ id: string }>).map((d) => d.id)).not.toContain(goodsId);
  });
});

/**
 * review 修复的反向流转：资格是持续约束，不只在「上架」那一刻生效。
 * 覆盖：授权撤销自动下架、停用/撤销后禁止重新上架、策略单一入口、返回值自洽。
 */
describe("持续售卖资格（review 修复）", () => {
  it("撤销授权：失去资格的门店在售菜自动下架，且不能重新上架", async () => {
    const created = await request(app)
      .post("/api/v1/store/goods")
      .set(auth(superToken))
      .send({ code: "GOODS_REVOKE", name: "授权撤回测试菜", guidePrice: 50, minPrice: 45, maxPrice: 60 });
    expect(created.status).toBe(201);
    const id = created.body.data.id as string;

    const granted = await request(app)
      .put(`/api/v1/store/goods/${id}/scopes`)
      .set(auth(superToken))
      .send({ distributionScope: "PARTIAL", orgUnitIds: [storeBUnitId] });
    expect(granted.status).toBe(200);

    const added = await request(app)
      .post(`/api/v1/store/stores/${storeBId}/goods`)
      .set(auth(superToken))
      .send({ goodsId: id });
    expect(added.status).toBe(201);
    const storeGoodsId = added.body.data.id as string;

    // 撤销 B 的授权（改为只授权 A）
    const revoked = await request(app)
      .put(`/api/v1/store/goods/${id}/scopes`)
      .set(auth(superToken))
      .send({ distributionScope: "PARTIAL", orgUnitIds: [storeAUnitId] });
    expect(revoked.status).toBe(200);

    const list = await request(app)
      .get(`/api/v1/store/stores/${storeBId}/goods`)
      .set(auth(superToken));
    const row = (list.body.data.list as Array<{ goodsId: string; status: string }>)
      .find((r) => r.goodsId === id);
    expect(row?.status).toBe("OFF_SALE");

    // 授权已撤销，不能借 patch 重新上架
    const relist = await request(app)
      .patch(`/api/v1/store/stores/${storeBId}/goods/${storeGoodsId}`)
      .set(auth(superToken))
      .send({ status: "ON_SALE" });
    expect(relist.status).toBe(403);
    expect(relist.body.message).toContain("未分发");
  });

  it("全网切到指定范围：未命中授权的门店在售菜自动下架", async () => {
    const created = await request(app)
      .post("/api/v1/store/goods")
      .set(auth(superToken))
      .send({ code: "GOODS_TOPARTIAL", name: "全网转指定测试菜", guidePrice: 40, minPrice: 35, maxPrice: 45 });
    expect(created.status).toBe(201);
    const id = created.body.data.id as string;

    const added = await request(app)
      .post(`/api/v1/store/stores/${storeBId}/goods`)
      .set(auth(superToken))
      .send({ goodsId: id });
    expect(added.status).toBe(201);

    // 从 ALL 切到 PARTIAL，只授权 A（B 失去资格）
    const scoped = await request(app)
      .put(`/api/v1/store/goods/${id}/scopes`)
      .set(auth(superToken))
      .send({ distributionScope: "PARTIAL", orgUnitIds: [storeAUnitId] });
    expect(scoped.status).toBe(200);

    const list = await request(app)
      .get(`/api/v1/store/stores/${storeBId}/goods`)
      .set(auth(superToken));
    const row = (list.body.data.list as Array<{ goodsId: string; status: string }>)
      .find((r) => r.goodsId === id);
    expect(row?.status).toBe("OFF_SALE");
  });

  it("品牌停用后已被自动下架，且不能借上架/改价重新挂回在售", async () => {
    const created = await request(app)
      .post("/api/v1/store/goods")
      .set(auth(superToken))
      .send({ code: "GOODS_OFF", name: "停用测试菜", guidePrice: 12, minPrice: 10, maxPrice: 15 });
    expect(created.status).toBe(201);
    const id = created.body.data.id as string;

    const added = await request(app)
      .post(`/api/v1/store/stores/${storeAId}/goods`)
      .set(auth(superToken))
      .send({ goodsId: id });
    expect(added.status).toBe(201);
    const storeGoodsId = added.body.data.id as string;

    const off = await request(app)
      .patch(`/api/v1/store/goods/${id}`)
      .set(auth(superToken))
      .send({ status: "DISABLED" });
    expect(off.status).toBe(200);

    const list = await request(app)
      .get(`/api/v1/store/stores/${storeAId}/goods`)
      .set(auth(superToken));
    const row = (list.body.data.list as Array<{ goodsId: string; status: string }>)
      .find((r) => r.goodsId === id);
    expect(row?.status).toBe("OFF_SALE");

    const relist = await request(app)
      .patch(`/api/v1/store/stores/${storeAId}/goods/${storeGoodsId}`)
      .set(auth(superToken))
      .send({ status: "ON_SALE" });
    expect(relist.status).toBe(400);
    expect(relist.body.message).toContain("停用");

    // 改价同时带 ON_SALE 也必须被拦
    const relistWithPrice = await request(app)
      .patch(`/api/v1/store/stores/${storeAId}/goods/${storeGoodsId}`)
      .set(auth(superToken))
      .send({ price: 13, status: "ON_SALE" });
    expect(relistWithPrice.status).toBe(400);
  });

  it("分发策略只认 setGoodsScopes：新建与 updateGoods 都不接受 distributionScope", async () => {
    const created = await request(app)
      .post("/api/v1/store/goods")
      .set(auth(superToken))
      .send({
        code: "GOODS_POLICY", name: "策略单一入口测试菜", guidePrice: 20, minPrice: 18, maxPrice: 22,
        distributionScope: "PARTIAL",
      });
    expect(created.status).toBe(201);
    const id = created.body.data.id as string;
    // 新建即便传 PARTIAL 也被剥离，固定 ALL —— 不存在「零授权 PARTIAL」半配置态
    expect(created.body.data.distributionScope).toBe("ALL");

    // Zod 默认剥离未声明字段：即便传了也不生效，策略不会被偷偷改掉
    const patched = await request(app)
      .patch(`/api/v1/store/goods/${id}`)
      .set(auth(superToken))
      .send({ name: "改名但不改策略", distributionScope: "PARTIAL" });
    expect(patched.status).toBe(200);
    expect(patched.body.data.name).toBe("改名但不改策略");
    expect(patched.body.data.distributionScope).toBe("ALL");
  });

  it("updateStoreGoods 按品牌层最新价格范围返回 priceOutOfRange", async () => {
    const created = await request(app)
      .post("/api/v1/store/goods")
      .set(auth(superToken))
      .send({ code: "GOODS_RANGE", name: "越界标记测试菜", guidePrice: 15, minPrice: 10, maxPrice: 20 });
    expect(created.status).toBe(201);
    const id = created.body.data.id as string;

    const added = await request(app)
      .post(`/api/v1/store/stores/${storeAId}/goods`)
      .set(auth(superToken))
      .send({ goodsId: id });
    expect(added.status).toBe(201);
    expect(added.body.data.priceOutOfRange).toBe(false);
    const storeGoodsId = added.body.data.id as string;

    // 品牌层把范围抬高到 [16,25]，门店历史价 15 越界，但不强制改写
    const narrowed = await request(app)
      .patch(`/api/v1/store/goods/${id}`)
      .set(auth(superToken))
      .send({ minPrice: 16, maxPrice: 25, guidePrice: 20 });
    expect(narrowed.status).toBe(200);

    // 仅改状态（非上架动作）也要带回正确的越界标记，不能恒为 false
    const patched = await request(app)
      .patch(`/api/v1/store/stores/${storeAId}/goods/${storeGoodsId}`)
      .set(auth(superToken))
      .send({ status: "SOLD_OUT" });
    expect(patched.status).toBe(200);
    expect(patched.body.data.priceOutOfRange).toBe(true);
  });

  it("售罄也受持续约束：撤销授权后 SOLD_OUT 自动下架，且不能标回售罄", async () => {
    const created = await request(app)
      .post("/api/v1/store/goods")
      .set(auth(superToken))
      .send({ code: "GOODS_SOLDOUT_REVOKE", name: "售罄撤回测试菜", guidePrice: 30, minPrice: 25, maxPrice: 35 });
    expect(created.status).toBe(201);
    const id = created.body.data.id as string;
    const granted = await request(app)
      .put(`/api/v1/store/goods/${id}/scopes`)
      .set(auth(superToken))
      .send({ distributionScope: "PARTIAL", orgUnitIds: [storeBUnitId] });
    expect(granted.status).toBe(200);

    const added = await request(app)
      .post(`/api/v1/store/stores/${storeBId}/goods`)
      .set(auth(superToken))
      .send({ goodsId: id });
    expect(added.status).toBe(201);
    const storeGoodsId = added.body.data.id as string;

    const soldOut = await request(app)
      .patch(`/api/v1/store/stores/${storeBId}/goods/${storeGoodsId}`)
      .set(auth(superToken))
      .send({ status: "SOLD_OUT" });
    expect(soldOut.status).toBe(200);

    // 售罄在顾客端通常仍展示，授权撤销后必须一并下架
    const revoked = await request(app)
      .put(`/api/v1/store/goods/${id}/scopes`)
      .set(auth(superToken))
      .send({ distributionScope: "PARTIAL", orgUnitIds: [storeAUnitId] });
    expect(revoked.status).toBe(200);

    const list = await request(app)
      .get(`/api/v1/store/stores/${storeBId}/goods`)
      .set(auth(superToken));
    const row = (list.body.data.list as Array<{ goodsId: string; status: string }>)
      .find((r) => r.goodsId === id);
    expect(row?.status).toBe("OFF_SALE");

    const relist = await request(app)
      .patch(`/api/v1/store/stores/${storeBId}/goods/${storeGoodsId}`)
      .set(auth(superToken))
      .send({ status: "SOLD_OUT" });
    expect(relist.status).toBe(403);
  });

  it("品牌停用：售罄记录同样下架，且不能标回售罄", async () => {
    const created = await request(app)
      .post("/api/v1/store/goods")
      .set(auth(superToken))
      .send({ code: "GOODS_SOLDOUT_OFF", name: "售罄停用测试菜", guidePrice: 16, minPrice: 14, maxPrice: 18 });
    expect(created.status).toBe(201);
    const id = created.body.data.id as string;
    const added = await request(app)
      .post(`/api/v1/store/stores/${storeAId}/goods`)
      .set(auth(superToken))
      .send({ goodsId: id });
    expect(added.status).toBe(201);
    const storeGoodsId = added.body.data.id as string;

    const soldOut = await request(app)
      .patch(`/api/v1/store/stores/${storeAId}/goods/${storeGoodsId}`)
      .set(auth(superToken))
      .send({ status: "SOLD_OUT" });
    expect(soldOut.status).toBe(200);

    const off = await request(app)
      .patch(`/api/v1/store/goods/${id}`)
      .set(auth(superToken))
      .send({ status: "DISABLED" });
    expect(off.status).toBe(200);

    const list = await request(app)
      .get(`/api/v1/store/stores/${storeAId}/goods`)
      .set(auth(superToken));
    const row = (list.body.data.list as Array<{ goodsId: string; status: string }>)
      .find((r) => r.goodsId === id);
    expect(row?.status).toBe("OFF_SALE");

    const relist = await request(app)
      .patch(`/api/v1/store/stores/${storeAId}/goods/${storeGoodsId}`)
      .set(auth(superToken))
      .send({ status: "SOLD_OUT" });
    expect(relist.status).toBe(400);
  });

  it("仅改价被资格拦下时，提示已失去售卖资格而不是不可上架", async () => {
    const created = await request(app)
      .post("/api/v1/store/goods")
      .set(auth(superToken))
      .send({ code: "GOODS_MSG", name: "文案测试菜", guidePrice: 22, minPrice: 20, maxPrice: 25 });
    expect(created.status).toBe(201);
    const id = created.body.data.id as string;
    const granted = await request(app)
      .put(`/api/v1/store/goods/${id}/scopes`)
      .set(auth(superToken))
      .send({ distributionScope: "PARTIAL", orgUnitIds: [storeAUnitId] });
    expect(granted.status).toBe(200);

    const added = await request(app)
      .post(`/api/v1/store/stores/${storeAId}/goods`)
      .set(auth(superToken))
      .send({ goodsId: id });
    expect(added.status).toBe(201);
    const storeGoodsId = added.body.data.id as string;

    const revoked = await request(app)
      .put(`/api/v1/store/goods/${id}/scopes`)
      .set(auth(superToken))
      .send({ distributionScope: "PARTIAL", orgUnitIds: [storeBUnitId] });
    expect(revoked.status).toBe(200);

    // 构造并发遗漏的异常态：记录因竞态仍停留在在卖态（正常会被联动下架）
    await pool.query("UPDATE store_goods SET status = 'SOLD_OUT' WHERE id = $1", [storeGoodsId]);

    // 门店只是改价（不传 status），target 仍是在卖态，应被资格拦下；
    // 提示要对应「已失去资格」这个业务动作，而不是「不可上架」（门店并没要求上架）
    const priceOnly = await request(app)
      .patch(`/api/v1/store/stores/${storeAId}/goods/${storeGoodsId}`)
      .set(auth(superToken))
      .send({ price: 21 });
    expect(priceOnly.status).toBe(403);
    expect(priceOnly.body.message).toContain("已失去本店售卖资格");
    expect(priceOnly.body.message).not.toContain("不可上架");
  });
});

describe("商品分类树与计价类型（一期）", () => {
  it("分类 CRUD：一级 → 子分类 → 改名 → 删除空分类", async () => {
    const root = await request(app)
      .post("/api/v1/store/categories")
      .set(auth(superToken))
      .send({ code: "CAT_FOOD", name: "食品" });
    expect(root.status).toBe(201);
    const rootId = root.body.data.id as string;
    expect(root.body.data.parentId).toBeNull();

    const child = await request(app)
      .post("/api/v1/store/categories")
      .set(auth(superToken))
      .send({ code: "CAT_DRINK", name: "酒水", parentId: rootId });
    expect(child.status).toBe(201);
    const childId = child.body.data.id as string;
    expect(child.body.data.parentId).toBe(rootId);

    const list = await request(app).get("/api/v1/store/categories").set(auth(superToken));
    expect(list.status).toBe(200);
    expect(list.body.data.map((c: { code: string }) => c.code)).toEqual(
      expect.arrayContaining(["CAT_FOOD", "CAT_DRINK"]),
    );

    const renamed = await request(app)
      .patch(`/api/v1/store/categories/${childId}`)
      .set(auth(superToken))
      .send({ name: "酒水饮料" });
    expect(renamed.status).toBe(200);
    expect(renamed.body.data.name).toBe("酒水饮料");

    // 有子分类的父分类不可删
    const delRoot = await request(app)
      .delete(`/api/v1/store/categories/${rootId}`)
      .set(auth(superToken));
    expect(delRoot.status).toBe(409);
    expect(delRoot.body.message).toContain("子分类");

    // 删子分类后再删父分类，成功
    expect((await request(app).delete(`/api/v1/store/categories/${childId}`).set(auth(superToken))).status).toBe(200);
    expect((await request(app).delete(`/api/v1/store/categories/${rootId}`).set(auth(superToken))).status).toBe(200);
  });

  it("商品可归属分类，按分类筛选商品库", async () => {
    const cat = await request(app)
      .post("/api/v1/store/categories")
      .set(auth(superToken))
      .send({ code: "CAT_SIGN", name: "招牌菜" });
    const catId = cat.body.data.id as string;

    const created = await request(app)
      .post("/api/v1/store/goods")
      .set(auth(superToken))
      .send({
        code: "GOODS_CAT", name: "分类测试菜", categoryId: catId,
        guidePrice: 30, minPrice: 28, maxPrice: 32,
      });
    expect(created.status).toBe(201);
    expect(created.body.data.categoryId).toBe(catId);
    expect(created.body.data.pricingType).toBe("FIXED");
    expect(created.body.data.unit).toBe("份");

    const filtered = await request(app)
      .get(`/api/v1/store/goods?categoryId=${catId}`)
      .set(auth(superToken));
    expect(filtered.status).toBe(200);
    expect(filtered.body.data.list.map((g: { code: string }) => g.code)).toContain("GOODS_CAT");

    // 分类下有商品时不可删
    const del = await request(app).delete(`/api/v1/store/categories/${catId}`).set(auth(superToken));
    expect(del.status).toBe(409);
    expect(del.body.message).toContain("商品");
  });

  it("称重商品：按单位单价建模，商品库返回计价类型与单位", async () => {
    const created = await request(app)
      .post("/api/v1/store/goods")
      .set(auth(superToken))
      .send({
        code: "GOODS_WEIGH", name: "称重凉菜", pricingType: "WEIGHTED", unit: "斤",
        guidePrice: 38, minPrice: 35, maxPrice: 45,
      });
    expect(created.status).toBe(201);
    expect(created.body.data.pricingType).toBe("WEIGHTED");
    expect(created.body.data.unit).toBe("斤");

    const filtered = await request(app)
      .get("/api/v1/store/goods?pricingType=WEIGHTED")
      .set(auth(superToken));
    expect(filtered.status).toBe(200);
    expect(filtered.body.data.list.map((g: { code: string }) => g.code)).toContain("GOODS_WEIGH");

    // 非法计价类型被拒
    const bad = await request(app)
      .post("/api/v1/store/goods")
      .set(auth(superToken))
      .send({ code: "GOODS_BAD", name: "非法计价", pricingType: "BY_BOX", guidePrice: 10, minPrice: 9, maxPrice: 11 });
    expect(bad.status).toBe(400);
  });

  it("编辑商品可切换计价类型与单位", async () => {
    const created = await request(app)
      .post("/api/v1/store/goods")
      .set(auth(superToken))
      .send({ code: "GOODS_SWITCH", name: "可切换计价", guidePrice: 20, minPrice: 18, maxPrice: 22 });
    const id = created.body.data.id as string;

    const patched = await request(app)
      .patch(`/api/v1/store/goods/${id}`)
      .set(auth(superToken))
      .send({ pricingType: "WEIGHTED", unit: "kg" });
    expect(patched.status).toBe(200);
    expect(patched.body.data.pricingType).toBe("WEIGHTED");
    expect(patched.body.data.unit).toBe("kg");
  });
});

describe("门店菜品权限：改价是字段级门槛，沽清仍给前厅", () => {
  let goodsId = "";
  let storeGoodsId = "";

  async function newStoreEmployee(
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
        storeId: storeAId,
        hireDate: "2026-12-19",
        monthlySalary: 5000,
        initialPassword: "Init@123456",
      });
    expect(created.status).toBe(201);
    const first = await login(created.body.data.employeeNo, "Init@123456");
    const changed = await request(app)
      .post("/api/v1/auth/change-password")
      .set(auth(first.token))
      .send({ oldPassword: "Init@123456", newPassword: "Active@123456" });
    expect(changed.status).toBe(200);
    // 收银台桌面端会话（POS 前厅沽清 / 店长工作台改价走桌面端凭证；web 登录令牌会被来源硬拦 403）
    return (await login(created.body.data.employeeNo, "Active@123456", "desktop-cashier")).token;
  }

  beforeAll(async () => {
    const goods = await request(app)
      .post("/api/v1/store/goods")
      .set(auth(superToken))
      .send({ code: "GOODS_PERM", name: "权限测试菜", guidePrice: 26, minPrice: 20, maxPrice: 30 });
    expect(goods.status).toBe(201);
    goodsId = goods.body.data.id as string;
    const added = await request(app)
      .post(`/api/v1/store/stores/${storeAId}/goods`)
      .set(auth(superToken))
      .send({ goodsId });
    expect(added.status).toBe(201);
    storeGoodsId = added.body.data.id as string;
  });

  it("服务员：可沽清/恢复在售，不可改价，不可上架新菜", async () => {
    const staffToken = await newStoreEmployee("权限员工", ROLE_CODES.STAFF, "13800000101");

    const soldOut = await request(app)
      .patch(`/api/v1/store/stores/${storeAId}/goods/${storeGoodsId}`)
      .set(auth(staffToken))
      .send({ status: "SOLD_OUT" });
    expect(soldOut.status).toBe(200);
    expect(soldOut.body.data.status).toBe("SOLD_OUT");

    const price = await request(app)
      .patch(`/api/v1/store/stores/${storeAId}/goods/${storeGoodsId}`)
      .set(auth(staffToken))
      .send({ price: 24 });
    expect(price.status).toBe(403);
    expect(price.body.code).toBe(ERROR_CODES.FORBIDDEN);

    // 只改状态时价格不被带改：驳回改价后售价仍是原值
    const list = await request(app)
      .get(`/api/v1/store/stores/${storeAId}/goods`)
      .set(auth(superToken));
    const row = (list.body.data.list as Array<{ id: string; price: number }>).find(
      (r) => r.id === storeGoodsId,
    )!;
    expect(row.price).toBe(26);

    const add = await request(app)
      .post(`/api/v1/store/stores/${storeAId}/goods`)
      .set(auth(staffToken))
      .send({ goodsId });
    expect(add.status).toBe(403);
  });

  it("店长：可在总部范围内改价", async () => {
    const managerToken = await newStoreEmployee("权限店长", ROLE_CODES.STORE_MANAGER, "13800000102");
    const patched = await request(app)
      .patch(`/api/v1/store/stores/${storeAId}/goods/${storeGoodsId}`)
      .set(auth(managerToken))
      .send({ price: 24 });
    expect(patched.status).toBe(200);
    expect(patched.body.data.price).toBe(24);
  });
});
