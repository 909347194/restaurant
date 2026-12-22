/**
 * 集成测试：门店菜品写接口「来源硬拦」（后端强制，不再只靠 web 前端收口）。
 *
 * 规则：门店菜品经营写接口（上架 POST /store/stores/:storeId/goods、改价/上下架/沽清
 * PATCH /store/stores/:storeId/goods/:goodsId、门店经营档案 PUT /dishes/stores/:storeId/goods/:goodsId/profile）
 * 要求 权限码命中 ∧（SUPER_ADMIN 角色 ∨ access token 带 src="desktop-workbench"）。
 * - 来源标记只由服务端按 refresh token 会话家族来源写入：登录 client=desktop-cashier 的家族
 *   （收银台桌面端：POS / 店长工作台 / 后厨屏）登录与刷新签发的 access token 都带 src；
 *   web 登录（缺省 / client=web）令牌不带 src；
 * - web 店长令牌即使有 menu:store:write / menu:price:write，写门店菜品也一律 403；
 * - 桌面端店长 / 厨师长（有权限码）可写；前厅服务员桌面端仅可沽清（pos:floor:write）；
 * - 超管（总部菜品管理员）在 web 可写；
 * - 刷新轮换沿用家族来源：桌面端刷新后仍是桌面令牌，web 刷新后仍是 web 令牌。
 */
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { ERROR_CODES, PERMISSIONS, ROLE_CODES, type RoleCode } from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";
import { ACCESS_TOKEN_SOURCE } from "../src/core/auth/jwt.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
let superToken = "";
let hqId = "";
let storeId = "";
let goodsAId = "";
let storeGoodsAId = "";
let goodsBId = "";
let goodsCId = "";
let managerDesktopToken = "";
let managerWebToken = "";
let staffDesktopToken = "";
let staffWebToken = "";
let managerNo = "";
let managerPassword = "";
let staffNo = "";
let staffPassword = "";
let seq = 0;

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

interface LoggedIn {
  accessToken: string;
  cookie: string;
  payload: Record<string, unknown>;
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
  client?: "web" | "desktop-cashier",
): Promise<LoggedIn> {
  const res = await request(app)
    .post("/api/v1/auth/login")
    .send({ employeeNo, password, ...(client ? { client } : {}) });
  if (res.status !== 200)
    throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
  const accessToken = res.body.data.accessToken as string;
  return {
    accessToken,
    cookie: (res.headers["set-cookie"]?.[0] ?? "").split(";")[0] ?? "",
    payload: decodePayload(accessToken),
  };
}

async function createEmployee(name: string, role: RoleCode, phone: string): Promise<string> {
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

async function activate(employeeNo: string, nextPassword: string): Promise<void> {
  const first = await login(employeeNo, "Init@123456");
  const changed = await request(app)
    .post("/api/v1/auth/change-password")
    .set(auth(first.accessToken))
    .send({ oldPassword: "Init@123456", newPassword: nextPassword });
  expect(changed.status, JSON.stringify(changed.body)).toBe(200);
}

async function createGoods(code: string, name: string, guidePrice: number): Promise<string> {
  const res = await request(app)
    .post("/api/v1/store/goods")
    .set(auth(superToken))
    .send({ code, name, guidePrice, minPrice: guidePrice - 5, maxPrice: guidePrice + 5 });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.id as string;
}

function patchStoreGoods(token: string, sgId: string, body: Record<string, unknown>) {
  return request(app)
    .patch(`/api/v1/store/stores/${storeId}/goods/${sgId}`)
    .set(auth(token))
    .send(body);
}

function putStoreProfile(token: string, gId: string) {
  return request(app)
    .put(`/api/v1/dishes/stores/${storeId}/goods/${gId}/profile`)
    .set(auth(token))
    .send({ portionNote: "大份约 500g" });
}

beforeAll(async () => {
  await pool.query(
    "TRUNCATE TABLE store_dish_profiles, dish_profiles, operation_logs, store_goods, goods_scope, goods, categories, stores, org_closure, org_units, refresh_tokens, employees RESTART IDENTITY CASCADE",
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
    .send({ code: "SRC_STORE_U", name: "来源硬拦一店", type: "STORE", parentId: hqId });
  expect(unit.status, JSON.stringify(unit.body)).toBe(201);
  const store = await request(app)
    .post("/api/v1/store/stores")
    .set(auth(superToken))
    .send({ orgUnitId: unit.body.data.id });
  expect(store.status, JSON.stringify(store.body)).toBe(201);
  storeId = store.body.data.id as string;

  goodsAId = await createGoods("SRC_A", "来源测试菜A", 30);
  goodsBId = await createGoods("SRC_B", "来源测试菜B", 20);
  goodsCId = await createGoods("SRC_C", "来源测试菜C", 22);
  const attached = await request(app)
    .post(`/api/v1/store/stores/${storeId}/goods`)
    .set(auth(superToken))
    .send({ goodsId: goodsAId });
  expect(attached.status, JSON.stringify(attached.body)).toBe(201);
  storeGoodsAId = attached.body.data.id as string;

  seq += 1;
  managerNo = await createEmployee(
    "来源店长",
    ROLE_CODES.STORE_MANAGER,
    `1381000${String(seq).padStart(4, "0")}`,
  );
  managerPassword = "Mgr@654321";
  await activate(managerNo, managerPassword);
  managerDesktopToken = (await login(managerNo, managerPassword, "desktop-cashier")).accessToken;
  managerWebToken = (await login(managerNo, managerPassword)).accessToken;

  seq += 1;
  staffNo = await createEmployee(
    "来源员工",
    ROLE_CODES.STAFF,
    `1381000${String(seq).padStart(4, "0")}`,
  );
  staffPassword = "Staff@654321";
  await activate(staffNo, staffPassword);
  staffDesktopToken = (await login(staffNo, staffPassword, "desktop-cashier")).accessToken;
  staffWebToken = (await login(staffNo, staffPassword)).accessToken;
});

describe("令牌来源标记：签发载荷", () => {
  it("桌面端登录（client=desktop-cashier）的 access token 带 src=desktop-workbench", async () => {
    const desktop = await login(managerNo, managerPassword, "desktop-cashier");
    expect(desktop.payload.src).toBe(ACCESS_TOKEN_SOURCE.DESKTOP_WORKBENCH);
  });

  it("web 登录（缺省或 client=web）的 access token 不带 src 声明", async () => {
    const webDefault = await login(managerNo, managerPassword);
    const webExplicit = await login(managerNo, managerPassword, "web");
    expect("src" in webDefault.payload).toBe(false);
    expect("src" in webExplicit.payload).toBe(false);
    expect(webDefault.payload.src).toBeUndefined();
  });

  it("非法 client 由入参校验拒绝（400），不能伪造来源", async () => {
    const res = await request(app)
      .post("/api/v1/auth/login")
      .send({ employeeNo: managerNo, password: managerPassword, client: "desktop-workbench" });
    expect(res.status).toBe(400);
  });
});

describe("店长 web 令牌：写门店菜品一律 403（权限码仍有，来源不放行）", () => {
  it("改价 403 且提示桌面端，价格不被改动", async () => {
    const res = await patchStoreGoods(managerWebToken, storeGoodsAId, { price: 35 });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe(ERROR_CODES.FORBIDDEN);
    expect(res.body.message).toContain("店长工作台");

    const list = await request(app)
      .get(`/api/v1/store/stores/${storeId}/goods`)
      .set(auth(superToken));
    const row = (list.body.data.list as Array<{ id: string; price: number }>).find(
      (r) => r.id === storeGoodsAId,
    )!;
    expect(row.price).toBe(30);
  });

  it("上下架 / 沽清 403", async () => {
    const soldOut = await patchStoreGoods(managerWebToken, storeGoodsAId, { status: "SOLD_OUT" });
    expect(soldOut.status).toBe(403);
    expect(soldOut.body.code).toBe(ERROR_CODES.FORBIDDEN);
  });

  it("上架新菜 403", async () => {
    const res = await request(app)
      .post(`/api/v1/store/stores/${storeId}/goods`)
      .set(auth(managerWebToken))
      .send({ goodsId: goodsBId });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe(ERROR_CODES.FORBIDDEN);
  });

  it("写门店经营档案 403", async () => {
    const res = await putStoreProfile(managerWebToken, goodsAId);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe(ERROR_CODES.FORBIDDEN);
  });
});

describe("店长桌面端凭证：门店菜品写接口放行（店长工作台 / POS）", () => {
  it("改价 200（总部价格范围内）", async () => {
    const res = await patchStoreGoods(managerDesktopToken, storeGoodsAId, { price: 35 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.price).toBe(35);
  });

  it("沽清 / 恢复在售 200", async () => {
    const soldOut = await patchStoreGoods(managerDesktopToken, storeGoodsAId, {
      status: "SOLD_OUT",
    });
    expect(soldOut.status, JSON.stringify(soldOut.body)).toBe(200);
    expect(soldOut.body.data.status).toBe("SOLD_OUT");
    const restore = await patchStoreGoods(managerDesktopToken, storeGoodsAId, {
      status: "ON_SALE",
    });
    expect(restore.status).toBe(200);
    expect(restore.body.data.status).toBe("ON_SALE");
  });

  it("上架新菜 201", async () => {
    const res = await request(app)
      .post(`/api/v1/store/stores/${storeId}/goods`)
      .set(auth(managerDesktopToken))
      .send({ goodsId: goodsBId });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  });

  it("写门店经营档案 200", async () => {
    const res = await putStoreProfile(managerDesktopToken, goodsAId);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.storeId).toBe(storeId);
  });
});

describe("前厅服务员桌面端：仅沽清放行，其余按权限码拒绝", () => {
  it("沽清 200（pos:floor:write）", async () => {
    const res = await patchStoreGoods(staffDesktopToken, storeGoodsAId, { status: "SOLD_OUT" });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const restore = await patchStoreGoods(staffDesktopToken, storeGoodsAId, { status: "ON_SALE" });
    expect(restore.status).toBe(200);
  });

  it("改价 403（无 menu:price:write）", async () => {
    const res = await patchStoreGoods(staffDesktopToken, storeGoodsAId, { price: 33 });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe(ERROR_CODES.FORBIDDEN);
  });

  it("上架 / 门店经营档案 403", async () => {
    const add = await request(app)
      .post(`/api/v1/store/stores/${storeId}/goods`)
      .set(auth(staffDesktopToken))
      .send({ goodsId: goodsBId });
    expect(add.status).toBe(403);
    const profile = await putStoreProfile(staffDesktopToken, goodsAId);
    expect(profile.status).toBe(403);
  });
});

describe("超管（总部菜品管理员）在 web 可写：角色放行", () => {
  it("超管 web 令牌（不带 src）改价 / 上下架 200", async () => {
    expect(decodePayload(superToken).src).toBeUndefined();
    const price = await patchStoreGoods(superToken, storeGoodsAId, { price: 34 });
    expect(price.status, JSON.stringify(price.body)).toBe(200);
    expect(price.body.data.price).toBe(34);
    const soldOut = await patchStoreGoods(superToken, storeGoodsAId, { status: "SOLD_OUT" });
    expect(soldOut.status).toBe(200);
    const restore = await patchStoreGoods(superToken, storeGoodsAId, { status: "ON_SALE" });
    expect(restore.status).toBe(200);
  });

  it("超管 web 令牌上架 / 写门店经营档案 201/200", async () => {
    const add = await request(app)
      .post(`/api/v1/store/stores/${storeId}/goods`)
      .set(auth(superToken))
      .send({ goodsId: goodsCId });
    expect(add.status, JSON.stringify(add.body)).toBe(201);
    const profile = await putStoreProfile(superToken, goodsAId);
    expect(profile.status, JSON.stringify(profile.body)).toBe(200);
  });
});

describe("刷新轮换沿用会话家族来源", () => {
  it("桌面端刷新后的新 access token 仍带 src，仍可改价", async () => {
    const desktop = await login(managerNo, managerPassword, "desktop-cashier");
    const refreshed = await request(app).post("/api/v1/auth/refresh").set("Cookie", desktop.cookie);
    expect(refreshed.status, JSON.stringify(refreshed.body)).toBe(200);
    const next = refreshed.body.data.accessToken as string;
    expect(decodePayload(next).src).toBe(ACCESS_TOKEN_SOURCE.DESKTOP_WORKBENCH);
    const res = await patchStoreGoods(next, storeGoodsAId, { price: 34 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  });

  it("web 刷新后的新 access token 仍不带 src，写门店菜品仍 403", async () => {
    const web = await login(managerNo, managerPassword, "web");
    const refreshed = await request(app).post("/api/v1/auth/refresh").set("Cookie", web.cookie);
    expect(refreshed.status, JSON.stringify(refreshed.body)).toBe(200);
    const next = refreshed.body.data.accessToken as string;
    expect("src" in decodePayload(next)).toBe(false);
    const res = await patchStoreGoods(next, storeGoodsAId, { price: 34 });
    expect(res.status).toBe(403);
  });
});

describe("权限码仍是前提：账号级例外不能绕过来源硬拦", () => {
  it("web 服务员即使被授予 menu:store:write / menu:price:write，改价仍 403", async () => {
    // 账号级授予需要超管接口；若接口形状不符契约则测试失败（不是静默跳过）
    const staffList = await request(app)
      .get("/api/v1/employees")
      .query({ keyword: staffNo })
      .set(auth(superToken));
    expect(staffList.status).toBe(200);
    const staffId = (staffList.body.data.list as Array<{ id: string; employeeNo: string }>).find(
      (e) => e.employeeNo === staffNo,
    )!.id;
    const grant = await request(app)
      .put(`/api/v1/employees/${staffId}/permissions`)
      .set(auth(superToken))
      .send({
        grants: [PERMISSIONS.MENU_STORE_WRITE, PERMISSIONS.MENU_PRICE_WRITE],
        revokes: [],
      });
    expect(grant.status, JSON.stringify(grant.body)).toBe(200);

    const webDenied = await patchStoreGoods(staffWebToken, storeGoodsAId, { price: 33 });
    expect(webDenied.status).toBe(403);
    expect(webDenied.body.message).toContain("店长工作台");

    // 同一账号走桌面端凭证（已获得的权限码 + 来源标记）放行
    const desktopAllowed = await patchStoreGoods(staffDesktopToken, storeGoodsAId, { price: 33 });
    expect(desktopAllowed.status, JSON.stringify(desktopAllowed.body)).toBe(200);
  });
});
