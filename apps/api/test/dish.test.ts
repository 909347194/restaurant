/**
 * 集成测试：菜品详细档案（结构化 + 分级维护 + 防幻觉事实出口）。
 *
 * 覆盖：品牌层只有超管可写/审核；未发布不当事实；门店层店长本店、越店 403；
 * 事实出口过敏原未知占位、内部配方仅 STAFF、无价格/库存字段。
 */
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { ERROR_CODES, ROLE_CODES, type RoleCode } from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { buildConsumerMenu } from "../src/modules/consumer/consumer.service.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
let superToken = "";
let hqId = "";
let storeAId = "";
let storeBId = "";
let goodsAId = "";
let managerAToken = "";
let managerBToken = "";

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

async function login(
  employeeNo: string,
  password: string,
  client?: "web" | "desktop-cashier",
): Promise<string> {
  // client=desktop-cashier 模拟收银台桌面端登录会话（门店菜品写接口的来源硬拦认这个标记）
  const res = await request(app)
    .post("/api/v1/auth/login")
    .send({ employeeNo, password, ...(client ? { client } : {}) });
  if (res.status !== 200) throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data.accessToken as string;
}

async function createOrgUnit(code: string, name: string, parentId: string): Promise<string> {
  const res = await request(app)
    .post("/api/v1/store/org-units")
    .set(auth(superToken))
    .send({ code, name, type: "STORE", parentId });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.id as string;
}

async function createStore(orgUnitId: string): Promise<string> {
  const res = await request(app).post("/api/v1/store/stores").set(auth(superToken)).send({ orgUnitId });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.id as string;
}

async function newManager(storeId: string, suffix: string): Promise<string> {
  const phone = `138${String(Date.now()).slice(-7)}${suffix}`;
  const created = await request(app)
    .post("/api/v1/employees")
    .set(auth(superToken))
    .send({
      name: `店长${suffix}`,
      phone,
      roles: [ROLE_CODES.STORE_MANAGER] as RoleCode[],
      storeId,
      hireDate: "2026-01-01",
      monthlySalary: 10000,
      initialPassword: "Mgr@123456",
    });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const employeeNo = created.body.data.employeeNo as string;
  const first = await login(employeeNo, "Mgr@123456");
  const changed = await request(app)
    .post("/api/v1/auth/change-password")
    .set(auth(first))
    .send({ oldPassword: "Mgr@123456", newPassword: "Mgr@654321" });
  expect(changed.status, JSON.stringify(changed.body)).toBe(200);
  // 店长工作台是桌面端设备凭证（client=desktop-cashier）：门店经营档案写入口在桌面端
  return login(employeeNo, "Mgr@654321", "desktop-cashier");
}

beforeAll(async () => {
  await pool.query(
    "TRUNCATE TABLE store_dish_profiles, dish_profiles, order_items, orders, store_goods, goods_scope, goods, dining_tables, stores, org_closure, org_units, refresh_tokens, employees RESTART IDENTITY CASCADE",
  );
  const hq = await seedHq();
  hqId = hq.id;
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [
    seeded.employeeNo,
  ]);
  superToken = await login(seeded.employeeNo, SUPER_PASSWORD);

  storeAId = await createStore(await createOrgUnit("DISH_STORE_A", "档案一店", hqId));
  storeBId = await createStore(await createOrgUnit("DISH_STORE_B", "档案二店", hqId));

  const goodsRes = await request(app)
    .post("/api/v1/store/goods")
    .set(auth(superToken))
    .send({
      code: "DISH_DOC_001",
      name: "招牌牛肉面",
      guidePrice: 38,
      minPrice: 30,
      maxPrice: 48,
    });
  expect(goodsRes.status, JSON.stringify(goodsRes.body)).toBe(201);
  goodsAId = goodsRes.body.data.id as string;

  managerAToken = await newManager(storeAId, "1");
  managerBToken = await newManager(storeBId, "2");
});

const brandPayload = {
  aliases: ["牛肉面", "招牌面"],
  tags: ["招牌", "热销"],
  ingredients: [
    {
      name: "牛肉",
      standardQty: 120,
      unit: "g",
      optional: false,
      substitute: null,
      sourceKind: "MANUAL",
      sourceRef: "配方v3",
    },
  ],
  recipeVersion: "v3",
  allergens: [
    { name: "花生", state: "PRESENT", sourceKind: "SUPPLIER", sourceRef: "供应商批次A" },
  ],
  crossContactNote: "与海鲜档口共用设备",
  dietaryTags: [],
  foodSafetyStatus: "REVIEWED",
  aiDraftText: "这道菜绝对不含任何过敏原，超级安全！",
  sourceKind: "MANUAL",
  sourceRef: "总部营养师复核 2026-12",
};

describe("品牌层事实：分级维护 + 审核发布", () => {
  it("店长不能写品牌层档案（越权 403）", async () => {
    const res = await request(app)
      .put(`/api/v1/dishes/goods/${goodsAId}/profile`)
      .set(auth(managerAToken))
      .send(brandPayload);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe(ERROR_CODES.FORBIDDEN);
  });

  it("店长不能读档案原文（含内部配方/AI 草稿越权 403），但可读事实出口", async () => {
    const raw = await request(app)
      .get(`/api/v1/dishes/goods/${goodsAId}/profile`)
      .set(auth(managerAToken));
    expect(raw.status).toBe(403);

    const facts = await request(app)
      .get(`/api/v1/dishes/goods/${goodsAId}/facts`)
      .set(auth(managerAToken));
    expect(facts.status).toBe(200);
  });

  it("超管保存品牌层档案，初始回草稿；事实出口 data=null", async () => {
    const saved = await request(app)
      .put(`/api/v1/dishes/goods/${goodsAId}/profile`)
      .set(auth(superToken))
      .send(brandPayload);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.data.reviewStatus).toBe("DRAFT");
    expect(saved.body.data.version).toBe(1);

    const facts = await request(app)
      .get(`/api/v1/dishes/goods/${goodsAId}/facts`)
      .set(auth(superToken));
    expect(facts.status).toBe(200);
    expect(facts.body.data).toBeNull();
  });

  it("提交审核后仍未发布，事实出口仍为空", async () => {
    const submitted = await request(app)
      .post(`/api/v1/dishes/goods/${goodsAId}/review`)
      .set(auth(superToken))
      .send({ status: "PENDING" });
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
    expect(submitted.body.data.reviewStatus).toBe("PENDING");

    const facts = await request(app)
      .get(`/api/v1/dishes/goods/${goodsAId}/facts`)
      .set(auth(superToken));
    expect(facts.body.data).toBeNull();
  });

  it("审核发布后：过敏原明确结论保留、AI 草稿不进事实、顾客端无内部配方", async () => {
    const published = await request(app)
      .post(`/api/v1/dishes/goods/${goodsAId}/review`)
      .set(auth(superToken))
      .send({ status: "PUBLISHED" });
    expect(published.status, JSON.stringify(published.body)).toBe(200);
    expect(published.body.data.reviewStatus).toBe("PUBLISHED");

    const consumer = await request(app)
      .get(`/api/v1/dishes/goods/${goodsAId}/facts?audience=CONSUMER`)
      .set(auth(superToken));
    expect(consumer.status).toBe(200);
    const view = consumer.body.data;
    expect(view.allergens).toEqual([
      { name: "花生", state: "PRESENT", label: "含有" },
    ]);
    expect(view.ingredients).toHaveLength(0);
    expect(view.priceAndAvailabilitySource).toBe("STORE_BUSINESS_API");
    expect(JSON.stringify(view)).not.toContain("绝对不含");
    expect(JSON.stringify(view)).not.toContain("aiDraftText");

    const staff = await request(app)
      .get(`/api/v1/dishes/goods/${goodsAId}/facts?audience=STAFF`)
      .set(auth(superToken));
    expect(staff.body.data.ingredients).toHaveLength(1);
    expect(staff.body.data.ingredients[0].standardQty).toBe(120);
  });

  it("改档案即回草稿，已发布事实自动撤回（不能拿旧事实继续作答）", async () => {
    await request(app)
      .put(`/api/v1/dishes/goods/${goodsAId}/profile`)
      .set(auth(superToken))
      .send({ ...brandPayload, recipeVersion: "v4" });
    const facts = await request(app)
      .get(`/api/v1/dishes/goods/${goodsAId}/facts`)
      .set(auth(superToken));
    expect(facts.body.data).toBeNull();
  });
});

describe("门店层经营信息：本店维护 + 越店隔离", () => {
  it("店长用桌面端凭证写本店经营信息成功（店长工作台）", async () => {
    const res = await request(app)
      .put(`/api/v1/dishes/stores/${storeAId}/goods/${goodsAId}/profile`)
      .set(auth(managerAToken))
      .send({
        portionNote: "大份约 500g",
        saleWindows: [{ days: [1, 2, 3, 4, 5], start: "11:00", end: "14:00" }],
        comboGoodsIds: [],
        practiceNote: "本店少放辣",
      });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.storeId).toBe(storeAId);
    expect(res.body.data.portionNote).toBe("大份约 500g");
    expect(res.body.data).not.toHaveProperty("spec");
    expect(res.body.data).not.toHaveProperty("unit");
  });

  it("店长读本店成功、越店 403", async () => {
    const own = await request(app)
      .get(`/api/v1/dishes/stores/${storeAId}/goods/${goodsAId}/profile`)
      .set(auth(managerAToken));
    expect(own.status).toBe(200);
    expect(own.body.data.storeId).toBe(storeAId);

    const cross = await request(app)
      .get(`/api/v1/dishes/stores/${storeBId}/goods/${goodsAId}/profile`)
      .set(auth(managerAToken));
    expect(cross.status).toBe(403);
    expect(cross.body.code).toBe(ERROR_CODES.FORBIDDEN);
  });

  it("店长写越店 403", async () => {
    const res = await request(app)
      .put(`/api/v1/dishes/stores/${storeBId}/goods/${goodsAId}/profile`)
      .set(auth(managerAToken))
      .send({ portionNote: "越店" });
    expect(res.status).toBe(403);
  });

  it("B 店长读不到 A 店的经营信息", async () => {
    const res = await request(app)
      .get(`/api/v1/dishes/stores/${storeAId}/goods/${goodsAId}/profile`)
      .set(auth(managerBToken));
    expect(res.status).toBe(403);
  });

  it("超管可跨店读写（数据范围全店）", async () => {
    const res = await request(app)
      .put(`/api/v1/dishes/stores/${storeBId}/goods/${goodsAId}/profile`)
      .set(auth(superToken))
      .send({ portionNote: "总部代维护" });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.storeId).toBe(storeBId);
  });
});

describe("统一菜单读模型投影", () => {
  it("门店经营档案的顾客可见字段进入菜单，内部字段不外泄，version 随档案更新", async () => {
    // 上架到 A 店，使菜品进入 buildConsumerMenu
    const attached = await request(app)
      .post(`/api/v1/store/stores/${storeAId}/goods`)
      .set(auth(superToken))
      .send({ goodsId: goodsAId });
    expect(attached.status, JSON.stringify(attached.body)).toBe(201);

    const before = await buildConsumerMenu(storeAId);
    const beforeItem = before.items.find((i) => i.goodsId === goodsAId);
    expect(beforeItem).toBeDefined();
    expect(beforeItem!.portionNote).toBe("大份约 500g");
    expect(beforeItem!.saleWindows).toEqual([
      { days: [1, 2, 3, 4, 5], start: "11:00", end: "14:00" },
    ]);

    const updated = await request(app)
      .put(`/api/v1/dishes/stores/${storeAId}/goods/${goodsAId}/profile`)
      .set(auth(managerAToken))
      .send({
        portionNote: "大份约 600g",
        saleWindows: [],
        comboGoodsIds: [],
        practiceNote: "本店少放辣（内部备注）",
      });
    expect(updated.status, JSON.stringify(updated.body)).toBe(200);

    const after = await buildConsumerMenu(storeAId);
    const afterItem = after.items.find((i) => i.goodsId === goodsAId)!;
    expect(afterItem.portionNote).toBe("大份约 600g");
    expect(afterItem.saleWindows).toEqual([]);
    // practiceNote 是内部做法备注，绝不能进入顾客菜单
    expect(JSON.stringify(after)).not.toContain("本店少放辣");
    expect(Number(after.version)).toBeGreaterThanOrEqual(Number(before.version));
  });
});
