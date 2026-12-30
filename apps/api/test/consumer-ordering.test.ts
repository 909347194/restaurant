/**
 * 集成测试：顾客扫码点单（P0）。
 * 覆盖：门店级配置开关与权限 / 桌码验签解析/自助开台/同桌复用 / 菜单可点性 /
 *       同桌共享购物车（幂等、合并、实时不可用标记）/ 提交订单（来源、幂等、轮次）/
 *       员工收款/退菜/结账/reopen/清台后的顾客读模型与写拦截 / 越权隔离。
 */
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { ERROR_CODES, PERMISSIONS, ROLE_CODES } from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
let superToken = "";
let hqId = "";
let storeAId = "";
let tableId = "";
let managerToken = "";
let staffToken = "";
let fixedSgId = "";
let weightedSgId = "";
let soldOutSgId = "";
let skuId = "";
let requiredOptionId = "";
let extraOptionId = "";
let extraGroupId = "";
let fixedCategoryId = "";
let signature = "";
let seq = 0;

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

async function login(employeeNo: string, password: string): Promise<string> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200) throw new Error(`login failed ${res.status}`);
  return res.body.data.accessToken as string;
}

async function activeEmployee(name: string, role: string, storeId?: string): Promise<string> {
  seq += 1;
  const phone = `136${String(Date.now()).slice(-6)}${String(seq).padStart(2, "0")}`;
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
  const eNo = created.body.data.employeeNo as string;
  const first = await login(eNo, "Init@123456");
  await request(app)
    .post("/api/v1/auth/change-password")
    .set(auth(first))
    .send({ oldPassword: "Init@123456", newPassword: "Active@123456" });
  return login(eNo, "Active@123456");
}

async function newGoods(
  code: string,
  name: string,
  pricingType: string,
  unit: string,
  price: number,
  categoryId?: string,
) {
  const res = await request(app)
    .post("/api/v1/store/goods")
    .set(auth(superToken))
    .send({
      code,
      name,
      pricingType,
      unit,
      guidePrice: price,
      minPrice: price - 5,
      maxPrice: price + 5,
      ...(categoryId ? { categoryId } : {}),
    });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}

async function resolveQr(guestBody: Record<string, unknown>) {
  return request(app).post("/api/v1/consumer/qr/resolve").send({
    storeId: storeAId,
    tableId,
    signature,
    ...guestBody,
  });
}

beforeAll(async () => {
  await pool.query(
    `TRUNCATE TABLE table_sessions, dining_tables, store_goods, goods_scope, goods, categories,
       stores, org_closure, org_units, refresh_tokens, employees RESTART IDENTITY CASCADE`,
  );
  const hq = await seedHq();
  hqId = hq.id;
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [
    seeded.employeeNo,
  ]);
  superToken = await login(seeded.employeeNo, SUPER_PASSWORD);

  const unit = await request(app)
    .post("/api/v1/store/org-units")
    .set(auth(superToken))
    .send({ code: "CON_A", name: "扫码点单测试A店", type: "STORE", parentId: hqId });
  expect(unit.status).toBe(201);
  const store = await request(app)
    .post("/api/v1/store/stores")
    .set(auth(superToken))
    .send({ orgUnitId: unit.body.data.id });
  expect(store.status).toBe(201);
  storeAId = store.body.data.id as string;

  const table = await request(app)
    .post(`/api/v1/store/stores/${storeAId}/tables`)
    .set(auth(superToken))
    .send({ name: "C01", capacity: 4 });
  expect(table.status).toBe(201);
  tableId = table.body.data.id as string;

  managerToken = await activeEmployee("扫码店长", ROLE_CODES.STORE_MANAGER, storeAId);
  staffToken = await activeEmployee("扫码员工", ROLE_CODES.STAFF, storeAId);

  const category = await request(app)
    .post("/api/v1/store/categories")
    .set(auth(superToken))
    .send({ code: "CON_CAT", name: "热菜", sortOrder: 1 });
  expect(category.status).toBe(201);
  fixedCategoryId = category.body.data.id as string;
  const fixedGoodsId = await newGoods("CON_FIXED", "招牌小炒", "FIXED", "份", 28, fixedCategoryId);
  const weightedGoodsId = await newGoods("CON_WEIGHTED", "白灼虾", "WEIGHTED", "斤", 88);
  const soldOutGoodsId = await newGoods("CON_SOLDOUT", "售罄凉菜", "FIXED", "份", 12);

  const sg1 = await request(app)
    .post(`/api/v1/store/stores/${storeAId}/goods`)
    .set(auth(superToken))
    .send({ goodsId: fixedGoodsId, price: 30 });
  expect(sg1.status).toBe(201);
  fixedSgId = sg1.body.data.id as string;
  const sg2 = await request(app)
    .post(`/api/v1/store/stores/${storeAId}/goods`)
    .set(auth(superToken))
    .send({ goodsId: weightedGoodsId, price: 88 });
  expect(sg2.status).toBe(201);
  weightedSgId = sg2.body.data.id as string;
  const sg3 = await request(app)
    .post(`/api/v1/store/stores/${storeAId}/goods`)
    .set(auth(superToken))
    .send({ goodsId: soldOutGoodsId, price: 12 });
  expect(sg3.status).toBe(201);
  soldOutSgId = sg3.body.data.id as string;
  await request(app)
    .patch(`/api/v1/store/stores/${storeAId}/goods/${soldOutSgId}`)
    .set(auth(superToken))
    .send({ status: "SOLD_OUT" });

  const sku = await request(app)
    .post(`/api/v1/store/goods/${fixedGoodsId}/skus`)
    .set(auth(superToken))
    .send({ code: "BIG", name: "大份", priceAdjust: 5, sortOrder: 1 });
  expect(sku.status).toBe(201);
  skuId = sku.body.data.id as string;
  const group = await request(app)
    .post(`/api/v1/store/goods/${fixedGoodsId}/option-groups`)
    .set(auth(superToken))
    .send({ name: "辣度", selectMode: "SINGLE", required: true, sortOrder: 1 });
  expect(group.status).toBe(201);
  const opt1 = await request(app)
    .post(`/api/v1/store/option-groups/${group.body.data.id}/options`)
    .set(auth(superToken))
    .send({ name: "微辣", priceAdjust: 0 });
  expect(opt1.status).toBe(201);
  requiredOptionId = opt1.body.data.id as string;
  const extraGroup = await request(app)
    .post(`/api/v1/store/goods/${fixedGoodsId}/option-groups`)
    .set(auth(superToken))
    .send({ name: "加料", selectMode: "MULTIPLE", required: false, sortOrder: 2 });
  const opt2 = await request(app)
    .post(`/api/v1/store/option-groups/${extraGroup.body.data.id}/options`)
    .set(auth(superToken))
    .send({ name: "加蛋", priceAdjust: 2 });
  extraOptionId = opt2.body.data.id as string;
  extraGroupId = extraGroup.body.data.id as string;

  const qr = await request(app)
    .get(`/api/v1/table-sessions/qr/${storeAId}/tables/${tableId}`)
    .set(auth(managerToken));
  expect(qr.status).toBe(200);
  signature = qr.body.data.signature as string;
  expect(qr.body.data.scanUrl).toContain("/scan?");
});

describe("门店级配置", () => {
  it("默认未开启扫码点单，解析桌码返回 40901", async () => {
    const settings = await request(app)
      .get(`/api/v1/store/stores/${storeAId}/consumer-settings`)
      .set(auth(managerToken));
    expect(settings.status).toBe(200);
    expect(settings.body.data).toMatchObject({
      storeId: storeAId,
      orderingEnabled: false,
      acceptingOrders: true,
      allowSelfOpen: true,
      themePreset: "CLASSIC",
      templateKey: "QUICK_ORDER",
      logoUrl: null,
      coverUrl: null,
      heroTitle: null,
      accentColor: null,
    });
    const res = await resolveQr({ partySize: 2 });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe(ERROR_CODES.CONSUMER_ORDERING_DISABLED);
  });

  it("普通员工无配置权限；店长仅可改运营开关，总部可发布品牌配置", async () => {
    const denied = await request(app)
      .patch(`/api/v1/store/stores/${storeAId}/consumer-settings`)
      .set(auth(staffToken))
      .send({ orderingEnabled: true });
    expect(denied.status).toBe(403);
    expect(PERMISSIONS.POS_CASHIER_WRITE).toBeTruthy();

    // 门店（店长/经理）只允许三个运营快捷开关
    const quick = await request(app)
      .patch(`/api/v1/store/stores/${storeAId}/consumer-settings`)
      .set(auth(managerToken))
      .send({ orderingEnabled: true, allowSelfOpen: true, acceptingOrders: true });
    expect(quick.status).toBe(200);
    expect(quick.body.data).toMatchObject({
      orderingEnabled: true,
      acceptingOrders: true,
      allowSelfOpen: true,
      themePreset: "CLASSIC",
      templateKey: "QUICK_ORDER",
      announcement: null,
    });

    // 门店越界改主题/模板/公告/品牌素材 → 403，且不产生部分写入
    const forbidden = await request(app)
      .patch(`/api/v1/store/stores/${storeAId}/consumer-settings`)
      .set(auth(managerToken))
      .send({ orderingEnabled: false, themePreset: "TEA", announcement: "越界公告" });
    expect(forbidden.status).toBe(403);
    const afterForbidden = await request(app)
      .get(`/api/v1/store/stores/${storeAId}/consumer-settings`)
      .set(auth(managerToken));
    expect(afterForbidden.body.data).toMatchObject({ orderingEnabled: true, themePreset: "CLASSIC", announcement: null });

    // 总部（超管）负责主题、模板、品牌素材与公告，保存即发布
    const saved = await request(app)
      .patch(`/api/v1/store/stores/${storeAId}/consumer-settings`)
      .set(auth(superToken))
      .send({
        announcement: "扫码点单更快捷",
        themePreset: "TEA",
        templateKey: "GROUP_DINING",
        logoUrl: "https://cdn.example.com/store/logo.png",
        coverUrl: "https://cdn.example.com/store/cover.jpg",
        heroTitle: "炭火现烤 · 聚餐首选",
        accentColor: "#9a3e1f",
      });
    expect(saved.status).toBe(200);
    expect(saved.body.data).toMatchObject({
      orderingEnabled: true,
      acceptingOrders: true,
      allowSelfOpen: true,
      announcement: "扫码点单更快捷",
      themePreset: "TEA",
      templateKey: "GROUP_DINING",
      logoUrl: "https://cdn.example.com/store/logo.png",
      coverUrl: "https://cdn.example.com/store/cover.jpg",
      heroTitle: "炭火现烤 · 聚餐首选",
      accentColor: "#9A3E1F",
    });
  });

  it("发布记录与回滚：每次保存生成版本，仅总部可回滚，回滚作为新版本重新发布", async () => {
    const listForManager = await request(app)
      .get(`/api/v1/store/stores/${storeAId}/consumer-settings/revisions`)
      .set(auth(managerToken));
    expect(listForManager.status).toBe(200);
    const revisions = listForManager.body.data as Array<Record<string, any>>;
    expect(revisions.length).toBeGreaterThanOrEqual(2);
    expect(revisions[0]).toMatchObject({ version: 2, source: "HQ" });
    expect(revisions[0]!.snapshot).toMatchObject({ themePreset: "TEA", templateKey: "GROUP_DINING", accentColor: "#9A3E1F" });
    expect(revisions[1]).toMatchObject({ version: 1, source: "STORE" });
    expect(revisions[1]!.snapshot).toMatchObject({ orderingEnabled: true, themePreset: "CLASSIC" });

    // 店长与普通员工不能回滚（总部权限）
    const managerRollback = await request(app)
      .post(`/api/v1/store/stores/${storeAId}/consumer-settings/rollback`)
      .set(auth(managerToken))
      .send({ revisionId: revisions[1]!.id });
    expect(managerRollback.status).toBe(403);
    const staffRollback = await request(app)
      .post(`/api/v1/store/stores/${storeAId}/consumer-settings/rollback`)
      .set(auth(staffToken))
      .send({ revisionId: revisions[1]!.id });
    expect(staffRollback.status).toBe(403);

    // 超管回滚到 v1：主题/模板/公告/品牌恢复为默认，保留当时开启的运营开关
    const rolled = await request(app)
      .post(`/api/v1/store/stores/${storeAId}/consumer-settings/rollback`)
      .set(auth(superToken))
      .send({ revisionId: revisions[1]!.id });
    expect(rolled.status).toBe(200);
    expect(rolled.body.data).toMatchObject({
      orderingEnabled: true,
      allowSelfOpen: true,
      themePreset: "CLASSIC",
      templateKey: "QUICK_ORDER",
      logoUrl: null,
      coverUrl: null,
      heroTitle: null,
      accentColor: null,
      announcement: null,
    });

    const after = await request(app)
      .get(`/api/v1/store/stores/${storeAId}/consumer-settings/revisions`)
      .set(auth(superToken));
    expect(after.body.data[0]).toMatchObject({ version: 3, source: "ROLLBACK", note: "回滚至 v1" });

    // 回滚到 v2 恢复品牌配置，供后续扫码/菜单用例继续验证
    const restored = await request(app)
      .post(`/api/v1/store/stores/${storeAId}/consumer-settings/rollback`)
      .set(auth(superToken))
      .send({ revisionId: revisions[0]!.id });
    expect(restored.status).toBe(200);
    expect(restored.body.data).toMatchObject({ themePreset: "TEA", templateKey: "GROUP_DINING", announcement: "扫码点单更快捷" });

    // 概览接口：总部一次拿到所有门店配置
    const overview = await request(app)
      .get("/api/v1/store/stores/consumer-settings")
      .set(auth(superToken));
    expect(overview.status).toBe(200);
    expect(overview.body.data).toEqual(
      expect.arrayContaining([expect.objectContaining({ storeId: storeAId, templateKey: "GROUP_DINING" })]),
    );
  });

  it("非法强调色 / 模板 / 图片地址被校验拒绝 400", async () => {
    const badAccent = await request(app)
      .patch(`/api/v1/store/stores/${storeAId}/consumer-settings`)
      .set(auth(superToken))
      .send({ accentColor: "red" });
    expect(badAccent.status).toBe(400);
    const badTemplate = await request(app)
      .patch(`/api/v1/store/stores/${storeAId}/consumer-settings`)
      .set(auth(superToken))
      .send({ templateKey: "UNKNOWN" });
    expect(badTemplate.status).toBe(400);
    const badLogo = await request(app)
      .patch(`/api/v1/store/stores/${storeAId}/consumer-settings`)
      .set(auth(superToken))
      .send({ logoUrl: "javascript:alert(1)" });
    expect(badLogo.status).toBe(400);
  });

  it("公开门店目录仅返回已开启扫码点单的门店，并携带门店主题", async () => {
    const res = await request(app).get("/api/v1/consumer/stores");
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: storeAId,
          name: "扫码点单测试A店",
          orderingEnabled: true,
          themePreset: "TEA",
          templateKey: "GROUP_DINING",
          logoUrl: "https://cdn.example.com/store/logo.png",
          coverUrl: "https://cdn.example.com/store/cover.jpg",
          heroTitle: "炭火现烤 · 聚餐首选",
          accentColor: "#9A3E1F",
          announcement: "扫码点单更快捷",
        }),
      ]),
    );
    const detail = await request(app).get(`/api/v1/consumer/stores/${storeAId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.data).toMatchObject({
      id: storeAId,
      orderingEnabled: true,
      themePreset: "TEA",
      templateKey: "GROUP_DINING",
      logoUrl: "https://cdn.example.com/store/logo.png",
      heroTitle: "炭火现烤 · 聚餐首选",
      accentColor: "#9A3E1F",
      announcement: "扫码点单更快捷",
    });
  });
});

describe("扫码解析与自助开台", () => {
  it("签名篡改 403", async () => {
    const res = await request(app)
      .post("/api/v1/consumer/qr/resolve")
      .send({ storeId: storeAId, tableId, signature: "tampered-signature", partySize: 2 });
    expect(res.status).toBe(403);
  });

  it("无会话且未传人数 → needPartySize", async () => {
    const res = await resolveQr({});
    expect(res.status).toBe(200);
    expect(res.body.data.needPartySize).toBe(true);
    expect(typeof res.body.data.store.name).toBe("string");
    expect(res.body.data.table).toMatchObject({ id: tableId, name: "C01", capacity: 4 });
  });

  it("传人数开台 → 201 created=true，返回游客令牌与会话", async () => {
    const res = await resolveQr({ partySize: 3 });
    expect(res.status).toBe(201);
    expect(res.body.data.needPartySize).toBe(false);
    expect(res.body.data.created).toBe(true);
    expect(res.body.data.guestToken).toBeTruthy();
    expect(res.body.data.session).toMatchObject({
      storeId: storeAId,
      tableName: "C01",
      status: "OPEN",
      partySize: 3,
      settings: { acceptingOrders: true, announcement: "扫码点单更快捷" },
      store: expect.objectContaining({ id: storeAId, themePreset: "TEA" }),
      orders: [],
    });
  });

  it("同桌再次扫码 → 200 created=false 进入同一会话", async () => {
    const first = await resolveQr({ partySize: 2 });
    expect(first.status).toBe(200);
    expect(first.body.data.created).toBe(false);
    expect(first.body.data.session.tableName).toBe("C01");
  });
});

describe("菜单、共享购物车与下单", () => {
  let guestToken = "";

  it("获取菜单：称重/固定菜可点、售罄不可点，规格与选项仅返回启用项", async () => {
    const resolved = await resolveQr({});
    guestToken = resolved.body.data.guestToken;
    const res = await request(app).get("/api/v1/consumer/menu").set(auth(guestToken));
    expect(res.status).toBe(200);
    const items = res.body.data.items as Array<Record<string, unknown>>;
    const fixed = items.find((i) => i.storeGoodsId === fixedSgId);
    const weighted = items.find((i) => i.storeGoodsId === weightedSgId);
    const soldOut = items.find((i) => i.storeGoodsId === soldOutSgId);
    expect(fixed).toMatchObject({ name: "招牌小炒", price: 30, orderable: true, soldOut: false });
    expect((fixed!.optionGroups as unknown[]).length).toBe(2);
    // 称重菜顾客可下单：展示单价/单位与 WEIGHTED 计价类型，不再因称重被置为不可点
    expect(weighted).toMatchObject({
      pricingType: "WEIGHTED",
      unit: "斤",
      price: 88,
      orderable: true,
      soldOut: false,
    });
    expect(soldOut).toMatchObject({ orderable: false, soldOut: true });
  });

  it("令牌隔离：游客令牌不可访问员工接口，员工令牌不可访问顾客接口", async () => {
    const asStaff = await request(app).get("/api/v1/auth/me").set(auth(guestToken));
    expect(asStaff.status).toBe(401);
    const asGuest = await request(app).get("/api/v1/consumer/session").set(auth(managerToken));
    expect(asGuest.status).toBe(401);
  });

  it("购物车：必选规格校验、不可点商品拦截、幂等与同款合并", async () => {
    // 缺少必选选项
    const missing = await request(app)
      .post("/api/v1/consumer/cart/items")
      .set(auth(guestToken))
      .send({ opId: "op-missing-001", storeGoodsId: fixedSgId, quantity: 1 });
    expect(missing.status).toBe(400);

    // 称重菜可加购：待称重金额为 0、数量固定 1，不拉高购物车合计；重复加同款返回 409
    const weighted = await request(app)
      .post("/api/v1/consumer/cart/items")
      .set(auth(guestToken))
      .send({ opId: "op-weighted-01", storeGoodsId: weightedSgId, quantity: 1 });
    expect(weighted.status).toBe(200);
    expect(weighted.body.data.totalAmount).toBe(0);
    expect(weighted.body.data.items[0]).toMatchObject({
      pricingType: "WEIGHTED",
      unit: "斤",
      unitPrice: 88,
      quantity: 1,
      lineAmount: 0,
    });
    const weightedAgain = await request(app)
      .post("/api/v1/consumer/cart/items")
      .set(auth(guestToken))
      .send({ opId: "op-weighted-02", storeGoodsId: weightedSgId, quantity: 1 });
    expect(weightedAgain.status).toBe(409);
    // 售罄不可加
    const soldOut = await request(app)
      .post("/api/v1/consumer/cart/items")
      .set(auth(guestToken))
      .send({ opId: "op-soldout-01", storeGoodsId: soldOutSgId, quantity: 1 });
    expect(soldOut.status).toBe(400);
    // 清掉称重行，后续固定菜用例保持独立
    const clearWeighted = await request(app)
      .delete(`/api/v1/consumer/cart/items/${weighted.body.data.items[0].id as string}?opId=op-del-w-001`)
      .set(auth(guestToken));
    expect(clearWeighted.status).toBe(200);
    expect(clearWeighted.body.data.items).toHaveLength(0);

    const addBody = {
      opId: "op-add-000001",
      storeGoodsId: fixedSgId,
      skuId,
      optionIds: [requiredOptionId, extraOptionId],
      quantity: 2,
      remark: "少油",
    };
    const added = await request(app).post("/api/v1/consumer/cart/items").set(auth(guestToken)).send(addBody);
    expect(added.status).toBe(200);
    expect(added.body.data).toMatchObject({ itemCount: 2, totalAmount: 74 });
    expect(added.body.data.items[0]).toMatchObject({
      skuName: "大份",
      quantity: 2,
      unitPrice: 37,
      lineAmount: 74,
      remark: "少油",
      available: true,
    });
    expect(added.body.data.items[0].optionNames).toEqual(expect.arrayContaining(["微辣", "加蛋"]));

    // 同 opId 重放不重复累加
    const replay = await request(app).post("/api/v1/consumer/cart/items").set(auth(guestToken)).send(addBody);
    expect(replay.status).toBe(200);
    expect(replay.body.data.itemCount).toBe(2);

    // 不同 opId 同配置合并数量
    const merged = await request(app)
      .post("/api/v1/consumer/cart/items")
      .set(auth(guestToken))
      .send({ ...addBody, opId: "op-add-000002", optionIds: [extraOptionId, requiredOptionId], quantity: 1 });
    expect(merged.status).toBe(200);
    expect(merged.body.data.items).toHaveLength(1);
    expect(merged.body.data.items[0]).toMatchObject({ quantity: 3, lineAmount: 111 });

    const cartItemId = merged.body.data.items[0].id as string;
    const updated = await request(app)
      .patch(`/api/v1/consumer/cart/items/${cartItemId}`)
      .set(auth(guestToken))
      .send({ opId: "op-upd-000001", quantity: 1, remark: "不要香菜" });
    expect(updated.status).toBe(200);
    expect(updated.body.data.items[0]).toMatchObject({ quantity: 1, remark: "不要香菜" });

    const removed = await request(app)
      .delete(`/api/v1/consumer/cart/items/${cartItemId}?opId=op-del-000001`)
      .set(auth(guestToken));
    expect(removed.status).toBe(200);
    expect(removed.body.data.items).toHaveLength(0);

    // 已选选项组被门店停用：读购物车即标记不可用并拦截提交（与加购/下单核心校验同口径），不能显示成可点
    const withExtra = await request(app)
      .post("/api/v1/consumer/cart/items")
      .set(auth(guestToken))
      .send({
        opId: "op-add-000010",
        storeGoodsId: fixedSgId,
        skuId,
        optionIds: [requiredOptionId, extraOptionId],
        quantity: 1,
      });
    expect(withExtra.status).toBe(200);
    expect(withExtra.body.data.totalAmount).toBe(37);
    const disabledGroup = await request(app)
      .patch(`/api/v1/store/option-groups/${extraGroupId}`)
      .set(auth(superToken))
      .send({ status: "DISABLED" });
    expect(disabledGroup.status).toBe(200);
    const staleCart = await request(app).get("/api/v1/consumer/cart").set(auth(guestToken));
    expect(staleCart.status).toBe(200);
    expect(staleCart.body.data.hasUnavailable).toBe(true);
    expect(staleCart.body.data.totalAmount).toBe(0);
    expect(staleCart.body.data.items[0]).toMatchObject({
      available: false,
      unavailableReason: "选项已变更，请移除后重新选择",
    });
    const blockedByOption = await request(app)
      .post("/api/v1/consumer/orders")
      .set(auth(guestToken))
      .send({ opId: "op-submit-opt-disabled" });
    expect(blockedByOption.status).toBe(409);
    expect(blockedByOption.body.code).toBe(ERROR_CODES.CART_ITEM_UNAVAILABLE);
    await request(app)
      .patch(`/api/v1/store/option-groups/${extraGroupId}`)
      .set(auth(superToken))
      .send({ status: "ENABLED" });
    const restoredCart = await request(app).get("/api/v1/consumer/cart").set(auth(guestToken));
    expect(restoredCart.body.data.items[0]).toMatchObject({ available: true });
    const cleanup = await request(app)
      .delete(`/api/v1/consumer/cart/items/${withExtra.body.data.items[0].id as string}?opId=op-del-000002`)
      .set(auth(guestToken));
    expect(cleanup.status).toBe(200);
    expect(cleanup.body.data.items).toHaveLength(0);

    // 分类被停用后菜单不再展示该分类下菜品：购物车同样标不可用、拒绝继续加购与提交，避免「菜单看不见但还能点」
    const inCategory = await request(app)
      .post("/api/v1/consumer/cart/items")
      .set(auth(guestToken))
      .send({
        opId: "op-add-000011",
        storeGoodsId: fixedSgId,
        skuId,
        optionIds: [requiredOptionId],
        quantity: 1,
      });
    expect(inCategory.status).toBe(200);
    const disabledCategory = await request(app)
      .patch(`/api/v1/store/categories/${fixedCategoryId}`)
      .set(auth(superToken))
      .send({ status: "DISABLED" });
    expect(disabledCategory.status).toBe(200);
    const hiddenCart = await request(app).get("/api/v1/consumer/cart").set(auth(guestToken));
    expect(hiddenCart.body.data.hasUnavailable).toBe(true);
    expect(hiddenCart.body.data.totalAmount).toBe(0);
    expect(hiddenCart.body.data.items[0]).toMatchObject({
      available: false,
      unavailableReason: "商品已下架，请移除",
    });
    const addHidden = await request(app)
      .post("/api/v1/consumer/cart/items")
      .set(auth(guestToken))
      .send({
        opId: "op-add-000012",
        storeGoodsId: fixedSgId,
        skuId,
        optionIds: [requiredOptionId],
        quantity: 1,
      });
    expect(addHidden.status).toBe(400);
    const submitHidden = await request(app)
      .post("/api/v1/consumer/orders")
      .set(auth(guestToken))
      .send({ opId: "op-submit-cat-disabled" });
    expect(submitHidden.status).toBe(409);
    expect(submitHidden.body.code).toBe(ERROR_CODES.CART_ITEM_UNAVAILABLE);
    await request(app)
      .patch(`/api/v1/store/categories/${fixedCategoryId}`)
      .set(auth(superToken))
      .send({ status: "ACTIVE" });
    const cleanupHidden = await request(app)
      .delete(`/api/v1/consumer/cart/items/${inCategory.body.data.items[0].id as string}?opId=op-del-000003`)
      .set(auth(guestToken));
    expect(cleanupHidden.status).toBe(200);
    expect(cleanupHidden.body.data.items).toHaveLength(0);
  });

  it("购物车行商品售罄后标记不可用并拦截提交；恢复后可正常下单且幂等", async () => {
    const added = await request(app)
      .post("/api/v1/consumer/cart/items")
      .set(auth(guestToken))
      .send({
        opId: "op-add-000003",
        storeGoodsId: fixedSgId,
        skuId,
        optionIds: [requiredOptionId],
        quantity: 2,
      });
    expect(added.status).toBe(200);

    await request(app)
      .patch(`/api/v1/store/stores/${storeAId}/goods/${fixedSgId}`)
      .set(auth(superToken))
      .send({ status: "SOLD_OUT" });
    const cart = await request(app).get("/api/v1/consumer/cart").set(auth(guestToken));
    expect(cart.body.data.hasUnavailable).toBe(true);
    expect(cart.body.data.items[0]).toMatchObject({ available: false });
    const blocked = await request(app)
      .post("/api/v1/consumer/orders")
      .set(auth(guestToken))
      .send({ opId: "op-submit-blocked" });
    expect(blocked.status).toBe(409);
    expect(blocked.body.code).toBe(ERROR_CODES.CART_ITEM_UNAVAILABLE);

    await request(app)
      .patch(`/api/v1/store/stores/${storeAId}/goods/${fixedSgId}`)
      .set(auth(superToken))
      .send({ status: "ON_SALE" });

    const submitted = await request(app)
      .post("/api/v1/consumer/orders")
      .set(auth(guestToken))
      .send({ opId: "op-submit-0001", remark: "一起上" });
    expect(submitted.status).toBe(201);
    expect(submitted.body.data.order).toMatchObject({
      roundNo: 1,
      isAddOn: false,
      status: "CREATED",
      source: "CUSTOMER_QR",
      totalAmount: 70,
      unpaidAmount: 70,
      remark: "一起上",
    });
    expect(submitted.body.data.order.items[0]).toMatchObject({
      skuName: "大份",
      quantity: 2,
      unitPrice: 35,
      lineAmount: 70,
    });
    expect(submitted.body.data.session.orders).toHaveLength(1);
    expect(submitted.body.data.session.totals).toMatchObject({
      orderCount: 1,
      totalAmount: 70,
      unpaidAmount: 70,
      paidAmount: 0,
    });

    const cartAfter = await request(app).get("/api/v1/consumer/cart").set(auth(guestToken));
    expect(cartAfter.body.data.items).toHaveLength(0);

    const replay = await request(app)
      .post("/api/v1/consumer/orders")
      .set(auth(guestToken))
      .send({ opId: "op-submit-0001", remark: "一起上" });
    expect(replay.status).toBe(201);
    expect(replay.body.data.order.orderNo).toBe(submitted.body.data.order.orderNo);
    expect(replay.body.data.session.orders).toHaveLength(1);

    const empty = await request(app)
      .post("/api/v1/consumer/orders")
      .set(auth(guestToken))
      .send({ opId: "op-submit-empty1" });
    expect(empty.status).toBe(409);
    expect(empty.body.code).toBe(ERROR_CODES.CART_EMPTY);
  });

  it("员工端订单显示来源 CUSTOMER_QR 且无员工创建人；第二单为加菜轮次", async () => {
    const sessionRes = await request(app).get("/api/v1/consumer/session").set(auth(guestToken));
    const sessionId = sessionRes.body.data.id as string;
    const firstOrder = sessionRes.body.data.orders[0] as { orderId: string };

    const staffView = await request(app).get(`/api/v1/orders/${firstOrder.orderId}`).set(auth(managerToken));
    expect(staffView.status).toBe(200);
    expect(staffView.body.data.source).toBe("CUSTOMER_QR");
    expect(staffView.body.data.createdBy).toBeNull();

    const addForSecond = await request(app)
      .post("/api/v1/consumer/cart/items")
      .set(auth(guestToken))
      .send({ opId: "op-add-000004", storeGoodsId: fixedSgId, skuId, optionIds: [requiredOptionId], quantity: 1 });
    expect(addForSecond.status).toBe(200);
    const second = await request(app)
      .post("/api/v1/consumer/orders")
      .set(auth(guestToken))
      .send({ opId: "op-submit-0002" });
    expect(second.status).toBe(201);
    expect(second.body.data.order).toMatchObject({ roundNo: 2, isAddOn: true, totalAmount: 35 });
    expect(second.body.data.session.orders).toHaveLength(2);

    // 一号桌另一名同桌游客共用同一会话与购物车
    const secondGuest = await resolveQr({});
    const secondToken = secondGuest.body.data.guestToken as string;
    await request(app)
      .post("/api/v1/consumer/cart/items")
      .set(auth(guestToken))
      .send({ opId: "op-add-000005", storeGoodsId: fixedSgId, skuId, optionIds: [requiredOptionId], quantity: 1 });
    const sharedCart = await request(app).get("/api/v1/consumer/cart").set(auth(secondToken));
    expect(sharedCart.status).toBe(200);
    expect(sharedCart.body.data.itemCount).toBe(1);
    void sessionId;
  });
});

describe("员工操作后的顾客视图", () => {
  let guestToken = "";
  let sessionId = "";
  let orderIds: string[] = [];

  beforeAll(async () => {
    // 上面用例留下 2 张待收款订单；继续本轮
    const resolved = await resolveQr({});
    guestToken = resolved.body.data.guestToken;
    sessionId = resolved.body.data.session.id as string;
    orderIds = (resolved.body.data.session.orders as Array<{ orderId: string }>).map((o) => o.orderId);
    expect(orderIds).toHaveLength(2);
  });

  it("员工收款后顾客看到已付/待付变化；全部结账后顾客只读", async () => {
    const paid = await request(app)
      .post(`/api/v1/orders/${orderIds[0]}/pay`)
      .set(auth(managerToken))
      .send({ paymentMethod: "CASH", receivedAmount: 1000 });
    expect(paid.status).toBe(200);
    let session = await request(app).get("/api/v1/consumer/session").set(auth(guestToken));
    expect(session.body.data.totals).toMatchObject({ paidAmount: 70, unpaidAmount: 35 });
    expect(session.body.data.orders[0]).toMatchObject({ status: "PAID", paidAmount: 70, unpaidAmount: 0 });

    const paid2 = await request(app)
      .post(`/api/v1/orders/${orderIds[1]}/pay`)
      .set(auth(managerToken))
      .send({ paymentMethod: "CASH", receivedAmount: 100 });
    expect(paid2.status).toBe(200);
    const settled = await request(app)
      .post(`/api/v1/table-sessions/${sessionId}/settle`)
      .set(auth(managerToken));
    expect(settled.status).toBe(200);

    session = await request(app).get("/api/v1/consumer/session").set(auth(guestToken));
    expect(session.status).toBe(200);
    expect(session.body.data.status).toBe("SETTLED");
    expect(session.body.data.settings.acceptingOrders).toBe(true);

    const addAfterSettle = await request(app)
      .post("/api/v1/consumer/cart/items")
      .set(auth(guestToken))
      .send({ opId: "op-after-settle", storeGoodsId: fixedSgId, skuId, optionIds: [requiredOptionId], quantity: 1 });
    expect(addAfterSettle.status).toBe(409);
    expect(addAfterSettle.body.code).toBe(ERROR_CODES.SESSION_NOT_OPEN);

    const submitAfterSettle = await request(app)
      .post("/api/v1/consumer/orders")
      .set(auth(guestToken))
      .send({ opId: "op-submit-settled" });
    expect(submitAfterSettle.status).toBe(409);
    expect(submitAfterSettle.body.code).toBe(ERROR_CODES.SESSION_NOT_OPEN);

    // 先往购物车塞一行用于验证 reopen 后可加菜（当前 SETTLED 写拦截，所以先恢复到 OPEN 前清空残留无）
    const reopened = await request(app)
      .post(`/api/v1/table-sessions/${sessionId}/reopen`)
      .set(auth(managerToken));
    expect(reopened.status).toBe(200);
    const addAfterReopen = await request(app)
      .post("/api/v1/consumer/cart/items")
      .set(auth(guestToken))
      .send({ opId: "op-after-reopen", storeGoodsId: fixedSgId, skuId, optionIds: [requiredOptionId], quantity: 1 });
    expect(addAfterReopen.status).toBe(200);
    // 上一条用例同桌另一游客已加购 1 份，共享购物车合计 2 份
    expect(addAfterReopen.body.data.itemCount).toBe(2);

    // 再结账并清台 → 顾客仍可读历史，但不可写
    const order3 = await request(app)
      .post("/api/v1/consumer/orders")
      .set(auth(guestToken))
      .send({ opId: "op-submit-0003" });
    expect(order3.status).toBe(201);
    await request(app)
      .post(`/api/v1/orders/${order3.body.data.order.orderId}/pay`)
      .set(auth(managerToken))
      .send({ paymentMethod: "CASH", receivedAmount: 1000 });
    await request(app).post(`/api/v1/table-sessions/${sessionId}/settle`).set(auth(managerToken));
    const closed = await request(app).post(`/api/v1/table-sessions/${sessionId}/close`).set(auth(managerToken));
    expect(closed.status).toBe(200);

    session = await request(app).get("/api/v1/consumer/session").set(auth(guestToken));
    expect(session.status).toBe(200);
    expect(session.body.data.status).toBe("CLOSED");
    const afterClose = await request(app)
      .post("/api/v1/consumer/cart/items")
      .set(auth(guestToken))
      .send({ opId: "op-after-close", storeGoodsId: fixedSgId, skuId, optionIds: [requiredOptionId], quantity: 1 });
    expect(afterClose.status).toBe(409);
    expect(afterClose.body.code).toBe(ERROR_CODES.SESSION_NOT_OPEN);
  });

  it("暂停接单：已有会话可继续查看但不可加购/下单；恢复后可继续", async () => {
    // 新开一台（当前桌已 CLOSED，再扫码开新会话）
    const qr2 = await request(app)
      .post(`/api/v1/store/stores/${storeAId}/tables`)
      .set(auth(superToken))
      .send({ name: "C02", capacity: 2 });
    const table2 = qr2.body.data.id as string;
    const qr = await request(app)
      .get(`/api/v1/table-sessions/qr/${storeAId}/tables/${table2}`)
      .set(auth(managerToken));
    const sig2 = qr.body.data.signature as string;
    const resolved = await request(app)
      .post("/api/v1/consumer/qr/resolve")
      .send({ storeId: storeAId, tableId: table2, signature: sig2, partySize: 2 });
    expect(resolved.status).toBe(201);
    const token2 = resolved.body.data.guestToken as string;

    await request(app)
      .patch(`/api/v1/store/stores/${storeAId}/consumer-settings`)
      .set(auth(managerToken))
      .send({ acceptingOrders: false });
    const read = await request(app).get("/api/v1/consumer/session").set(auth(token2));
    expect(read.status).toBe(200);
    expect(read.body.data.settings.acceptingOrders).toBe(false);
    const blocked = await request(app)
      .post("/api/v1/consumer/cart/items")
      .set(auth(token2))
      .send({ opId: "op-paused-0001", storeGoodsId: fixedSgId, skuId, optionIds: [requiredOptionId], quantity: 1 });
    expect(blocked.status).toBe(409);
    expect(blocked.body.code).toBe(ERROR_CODES.CONSUMER_ORDERING_PAUSED);

    await request(app)
      .patch(`/api/v1/store/stores/${storeAId}/consumer-settings`)
      .set(auth(managerToken))
      .send({ acceptingOrders: true });
    const ok = await request(app)
      .post("/api/v1/consumer/cart/items")
      .set(auth(token2))
      .send({ opId: "op-resumed-001", storeGoodsId: fixedSgId, skuId, optionIds: [requiredOptionId], quantity: 1 });
    expect(ok.status).toBe(200);
  });

  it("关闭自助开台后，新桌不可自助开台；已有用餐中会话仍可扫码加入", async () => {
    await request(app)
      .patch(`/api/v1/store/stores/${storeAId}/consumer-settings`)
      .set(auth(managerToken))
      .send({ allowSelfOpen: false });

    // 已有 OPEN 会话的 C02 桌仍可直接加入
    const tables = await request(app)
      .get(`/api/v1/store/stores/${storeAId}/tables`)
      .set(auth(managerToken));
    const list = tables.body.data as Array<{ id: string; name: string }>;
    const table2 = list.find((t) => t.name === "C02");
    expect(table2).toBeTruthy();
    const qr2 = await request(app)
      .get(`/api/v1/table-sessions/qr/${storeAId}/tables/${table2!.id}`)
      .set(auth(managerToken));
    const joined = await request(app)
      .post("/api/v1/consumer/qr/resolve")
      .send({ storeId: storeAId, tableId: table2!.id, signature: qr2.body.data.signature });
    expect(joined.status).toBe(200);
    expect(joined.body.data.created).toBe(false);

    // 空闲新桌 C03：拒绝自助开台
    const t3 = await request(app)
      .post(`/api/v1/store/stores/${storeAId}/tables`)
      .set(auth(superToken))
      .send({ name: "C03", capacity: 2 });
    const table3Id = t3.body.data.id as string;
    const qr3 = await request(app)
      .get(`/api/v1/table-sessions/qr/${storeAId}/tables/${table3Id}`)
      .set(auth(managerToken));
    const res = await request(app)
      .post("/api/v1/consumer/qr/resolve")
      .send({ storeId: storeAId, tableId: table3Id, signature: qr3.body.data.signature, partySize: 2 });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe(ERROR_CODES.SELF_OPEN_DISABLED);
  });
});

describe("称重菜顾客下单、员工录入金额后才能收款", () => {
  let guestToken = "";
  let orderId = "";
  let weightedItemId = "";

  beforeAll(async () => {
    // 重新允许自助开台，用新桌 W01 开一个独立会话，避免影响前序桌台断言
    await request(app)
      .patch(`/api/v1/store/stores/${storeAId}/consumer-settings`)
      .set(auth(managerToken))
      .send({ allowSelfOpen: true, acceptingOrders: true });
    const tableRes = await request(app)
      .post(`/api/v1/store/stores/${storeAId}/tables`)
      .set(auth(superToken))
      .send({ name: "W01", capacity: 2 });
    expect(tableRes.status).toBe(201);
    const wTableId = tableRes.body.data.id as string;
    const qr = await request(app)
      .get(`/api/v1/table-sessions/qr/${storeAId}/tables/${wTableId}`)
      .set(auth(managerToken));
    const resolved = await request(app)
      .post("/api/v1/consumer/qr/resolve")
      .send({
        storeId: storeAId,
        tableId: wTableId,
        signature: qr.body.data.signature,
        partySize: 2,
      });
    expect(resolved.status).toBe(201);
    guestToken = resolved.body.data.guestToken as string;
  });

  it("顾客加购称重菜并提交：生成待称重行（weight=null, lineAmount=0），固定菜金额正常汇总", async () => {
    const addWeighted = await request(app)
      .post("/api/v1/consumer/cart/items")
      .set(auth(guestToken))
      .send({ opId: "op-w-cart-001", storeGoodsId: weightedSgId, quantity: 1 });
    expect(addWeighted.status).toBe(200);
    expect(addWeighted.body.data.items[0]).toMatchObject({
      pricingType: "WEIGHTED",
      unit: "斤",
      unitPrice: 88,
      quantity: 1,
      lineAmount: 0,
    });
    const addFixed = await request(app)
      .post("/api/v1/consumer/cart/items")
      .set(auth(guestToken))
      .send({
        opId: "op-w-cart-002",
        storeGoodsId: fixedSgId,
        skuId,
        optionIds: [requiredOptionId],
        quantity: 1,
      });
    expect(addFixed.status).toBe(200);
    expect(addFixed.body.data).toMatchObject({ itemCount: 2, totalAmount: 35 });

    const submitted = await request(app)
      .post("/api/v1/consumer/orders")
      .set(auth(guestToken))
      .send({ opId: "op-w-submit-001" });
    expect(submitted.status).toBe(201);
    const order = submitted.body.data.order as {
      orderId: string;
      totalAmount: number;
      items: Array<Record<string, unknown>>;
    };
    orderId = order.orderId;
    expect(order.totalAmount).toBe(35);
    const weightedItem = order.items.find((i) => i.pricingType === "WEIGHTED");
    expect(weightedItem).toMatchObject({
      unitPrice: 88,
      unit: "斤",
      quantity: 1,
      weight: null,
      lineAmount: 0,
      pricingType: "WEIGHTED",
    });
    weightedItemId = weightedItem!.id as string;
  });

  it("未录入称重金额前收款被 409 拦截", async () => {
    const blocked = await request(app)
      .post(`/api/v1/orders/${orderId}/pay`)
      .set(auth(managerToken))
      .send({ paymentMethod: "CASH", receivedAmount: 500 });
    expect(blocked.status).toBe(409);
    expect(blocked.body.message).toContain("称重");
  });

  it("员工录入称重金额：金额必填、仅称重行可录，录入后订单应收与顾客视图同步", async () => {
    const missingAmount = await request(app)
      .patch(`/api/v1/orders/${orderId}/items/${weightedItemId}/weight`)
      .set(auth(managerToken))
      .send({});
    expect(missingAmount.status).toBe(400);

    const nonPositive = await request(app)
      .patch(`/api/v1/orders/${orderId}/items/${weightedItemId}/weight`)
      .set(auth(managerToken))
      .send({ amount: 0 });
    expect(nonPositive.status).toBe(400);

    const fixedItemId = (
      (await request(app).get(`/api/v1/orders/${orderId}`).set(auth(managerToken))).body.data.items as Array<{
        id: string;
        pricingType: string;
      }>
    ).find((i) => i.pricingType !== "WEIGHTED")!.id;
    const wrongType = await request(app)
      .patch(`/api/v1/orders/${orderId}/items/${fixedItemId}/weight`)
      .set(auth(managerToken))
      .send({ amount: 10 });
    expect(wrongType.status).toBe(400);

    const recorded = await request(app)
      .patch(`/api/v1/orders/${orderId}/items/${weightedItemId}/weight`)
      .set(auth(managerToken))
      .send({ amount: 105.6, weight: 1.2 });
    expect(recorded.status).toBe(200);
    expect(recorded.body.data.totalAmount).toBe(140.6);
    const updatedItem = (recorded.body.data.items as Array<Record<string, unknown>>).find(
      (i) => i.id === weightedItemId,
    );
    expect(updatedItem).toMatchObject({ weight: 1.2, unit: "斤", lineAmount: 105.6 });

    // 已录入后再录一次应拒绝（避免重复改价）
    const twice = await request(app)
      .patch(`/api/v1/orders/${orderId}/items/${weightedItemId}/weight`)
      .set(auth(managerToken))
      .send({ amount: 50 });
    expect(twice.status).toBe(409);

    const guestView = await request(app).get("/api/v1/consumer/session").set(auth(guestToken));
    expect(guestView.status).toBe(200);
    const guestOrder = (guestView.body.data.orders as Array<Record<string, unknown>>).find(
      (o) => o.orderId === orderId,
    );
    expect(guestOrder).toMatchObject({ totalAmount: 140.6, unpaidAmount: 140.6 });
  });

  it("录入后不再待称重：已上菜/已收款不可改，正常收款成功", async () => {
    // 上菜后不可再改称重金额（另建一单验证上菜拦截）
    const addAgain = await request(app)
      .post("/api/v1/consumer/cart/items")
      .set(auth(guestToken))
      .send({ opId: "op-w-cart-003", storeGoodsId: weightedSgId, quantity: 1 });
    expect(addAgain.status).toBe(200);
    const second = await request(app)
      .post("/api/v1/consumer/orders")
      .set(auth(guestToken))
      .send({ opId: "op-w-submit-002" });
    expect(second.status).toBe(201);
    const secondOrder = second.body.data.order as { orderId: string; items: Array<Record<string, unknown>> };
    const secondSessionId = second.body.data.session.id as string;
    const secondWeightedId = secondOrder.items.find((i) => i.pricingType === "WEIGHTED")!.id as string;
    const served = await request(app)
      .patch(`/api/v1/table-sessions/${secondSessionId}/served-items`)
      .set(auth(managerToken))
      .send({ itemIds: [secondWeightedId], served: true });
    expect(served.status).toBe(200);
    const afterServe = await request(app)
      .patch(`/api/v1/orders/${secondOrder.orderId}/items/${secondWeightedId}/weight`)
      .set(auth(managerToken))
      .send({ amount: 88 });
    expect(afterServe.status).toBe(409);

    // 第一单已录入金额，可正常收款；收款后不可再改
    const paid = await request(app)
      .post(`/api/v1/orders/${orderId}/pay`)
      .set(auth(managerToken))
      .send({ paymentMethod: "CASH", receivedAmount: 200 });
    expect(paid.status).toBe(200);
    expect(paid.body.data.status).toBe("PAID");
    const afterPaid = await request(app)
      .patch(`/api/v1/orders/${orderId}/items/${weightedItemId}/weight`)
      .set(auth(managerToken))
      .send({ amount: 66 });
    expect(afterPaid.status).toBe(409);
  });
});