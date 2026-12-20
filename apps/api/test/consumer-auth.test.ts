/**
 * 集成测试：顾客会员与微信登录（小程序 M3）。
 * 覆盖：微信登录建/取会员与会话内绑定 / me / 登出解绑且桌会话可用 /
 *       qr/resolve 渠道（默认 H5、WECHAT_MINI）与扫码带入会员 / 下单 source/member_id/client_platform /
 *       我的订单只返回本人且分页 / 两套令牌互不越权。
 */
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ERROR_CODES } from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { BusinessError } from "../src/core/errors/business.error.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";
import { setWechatExchangeForTest } from "../src/modules/consumer/consumer-wechat.provider.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
let superToken = "";
let storeId = "";
let tableId = "";
let signature = "";
let fixedSgId = "";
let opSeq = 0;

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

function decodeJwt(token: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString("utf8")) as Record<
    string,
    unknown
  >;
}

async function loginEmployee(employeeNo: string, password: string): Promise<string> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200) throw new Error(`login failed ${res.status}`);
  return res.body.data.accessToken as string;
}

async function resolveQr(body: Record<string, unknown>, memberToken?: string) {
  const req = request(app).post("/api/v1/consumer/qr/resolve");
  if (memberToken) req.set(auth(memberToken));
  return req.send({ storeId, tableId, signature, ...body });
}

async function addCart(guestToken: string) {
  opSeq += 1;
  return request(app)
    .post("/api/v1/consumer/cart/items")
    .set(auth(guestToken))
    .send({ opId: `auth-op-${Date.now()}-${opSeq}`, storeGoodsId: fixedSgId, quantity: 1 });
}

async function submitOrder(guestToken: string) {
  await addCart(guestToken);
  opSeq += 1;
  const res = await request(app)
    .post("/api/v1/consumer/orders")
    .set(auth(guestToken))
    .send({ opId: `auth-submit-${Date.now()}-${opSeq}` });
  if (res.status !== 201) throw new Error(`submit failed ${res.status}`);
  return res.body.data as { order: { orderId: string; source: string; roundNo: number } };
}

async function loginWechat(code: string, guestToken?: string) {
  const req = request(app).post("/api/v1/consumer/auth/login");
  if (guestToken) req.set(auth(guestToken));
  return req.send({ provider: "WECHAT", code });
}

beforeAll(async () => {
  await pool.query(
    `TRUNCATE TABLE table_sessions, dining_tables, store_goods, goods_scope, goods, categories,
       stores, org_closure, org_units, refresh_tokens, employees,
       consumer_members, consumer_member_identities RESTART IDENTITY CASCADE`,
  );
  const hq = await seedHq();
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [
    seeded.employeeNo,
  ]);
  superToken = await loginEmployee(seeded.employeeNo, SUPER_PASSWORD);

  const unit = await request(app)
    .post("/api/v1/store/org-units")
    .set(auth(superToken))
    .send({ code: "AUTH_A", name: "会员测试A店", type: "STORE", parentId: hq.id });
  expect(unit.status).toBe(201);
  const store = await request(app)
    .post("/api/v1/store/stores")
    .set(auth(superToken))
    .send({ orgUnitId: unit.body.data.id });
  expect(store.status).toBe(201);
  storeId = store.body.data.id as string;

  const table = await request(app)
    .post(`/api/v1/store/stores/${storeId}/tables`)
    .set(auth(superToken))
    .send({ name: "A01", capacity: 4 });
  expect(table.status).toBe(201);
  tableId = table.body.data.id as string;

  const enabled = await request(app)
    .patch(`/api/v1/store/stores/${storeId}/consumer-settings`)
    .set(auth(superToken))
    .send({ orderingEnabled: true, acceptingOrders: true, allowSelfOpen: true });
  expect(enabled.status).toBe(200);

  const goods = await request(app)
    .post("/api/v1/store/goods")
    .set(auth(superToken))
    .send({ code: "AUTH_FIXED", name: "招牌拌面", pricingType: "FIXED", unit: "份", guidePrice: 20, minPrice: 15, maxPrice: 25 });
  expect(goods.status).toBe(201);
  const sg = await request(app)
    .post(`/api/v1/store/stores/${storeId}/goods`)
    .set(auth(superToken))
    .send({ goodsId: goods.body.data.id, price: 22 });
  expect(sg.status).toBe(201);
  fixedSgId = sg.body.data.id as string;

  const qr = await request(app)
    .get(`/api/v1/table-sessions/qr/${storeId}/tables/${tableId}`)
    .set(auth(superToken));
  expect(qr.status).toBe(200);
  signature = qr.body.data.signature as string;

  setWechatExchangeForTest(async (code: string) => {
    if (code === "bad") {
      throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "微信登录失败，请重试", 401);
    }
    return { openId: `openid-${code}`, unionId: null };
  });
});

afterAll(() => {
  setWechatExchangeForTest(null);
});

describe("顾客会员与微信登录", () => {
  let guestToken = "";
  let memberToken = "";
  let memberId = "";
  let boundGuestToken = "";
  let firstOrderId = "";

  it("H5 默认渠道：扫码默认 channel=H5、下单 source=CUSTOMER_QR；游客令牌不能访问会员接口", async () => {
    const resolved = await resolveQr({ partySize: 2 });
    expect(resolved.status).toBe(201);
    guestToken = resolved.body.data.guestToken as string;
    const claims = decodeJwt(guestToken);
    expect(claims.typ).toBe("guest");
    expect(claims.channel).toBe("H5");
    expect(claims.mid).toBeUndefined();

    const me = await request(app).get("/api/v1/consumer/me").set(auth(guestToken));
    expect(me.status).toBe(401);

    const submitted = await submitOrder(guestToken);
    expect(submitted.order.source).toBe("CUSTOMER_QR");
    const row = await pool.query<{ source: string; member_id: string | null; client_platform: string | null }>(
      "SELECT source, member_id, client_platform FROM orders WHERE id = $1",
      [submitted.order.orderId],
    );
    expect(row.rows[0]).toEqual({ source: "CUSTOMER_QR", member_id: null, client_platform: null });
  });

  it("微信登录：新建会员、同 openid 复用；会话内登录重签带 mid 的会话令牌；/me 返回会员", async () => {
    const resolved = await resolveQr({ partySize: 2, clientPlatform: "WECHAT_MINI" });
    expect(resolved.status).toBe(200);
    const miniGuestToken = resolved.body.data.guestToken as string;
    expect(decodeJwt(miniGuestToken).channel).toBe("WECHAT_MINI");

    const first = await loginWechat("wx-member-a", miniGuestToken);
    expect(first.status).toBe(200);
    memberToken = first.body.data.memberToken as string;
    memberId = first.body.data.member.id as string;
    boundGuestToken = first.body.data.guestToken as string;
    expect(first.body.data.member).toMatchObject({ id: memberId, status: "ACTIVE", nickname: null, avatarUrl: null });
    expect(decodeJwt(memberToken)).toMatchObject({ typ: "member", sub: memberId, provider: "WECHAT" });

    const boundClaims = decodeJwt(boundGuestToken);
    expect(boundClaims).toMatchObject({ typ: "guest", mid: memberId, channel: "WECHAT_MINI" });
    expect(boundClaims.sessionId).toBe(decodeJwt(miniGuestToken).sessionId);

    const again = await loginWechat("wx-member-a");
    expect(again.status).toBe(200);
    expect(again.body.data.member.id).toBe(memberId);
    expect(again.body.data.guestToken).toBeNull();

    const other = await loginWechat("wx-member-b");
    expect(other.status).toBe(200);
    expect(other.body.data.member.id).not.toBe(memberId);

    const me = await request(app).get("/api/v1/consumer/me").set(auth(memberToken));
    expect(me.status).toBe(200);
    expect(me.body.data).toMatchObject({ id: memberId, status: "ACTIVE" });
  });

  it("小程序渠道下单：source=CUSTOMER_MINI，写入 member_id/client_platform；会员历史订单只返回本人", async () => {
    const submitted = await submitOrder(boundGuestToken);
    firstOrderId = submitted.order.orderId;
    expect(submitted.order.source).toBe("CUSTOMER_MINI");
    const row = await pool.query<{ source: string; member_id: string | null; client_platform: string | null }>(
      "SELECT source, member_id, client_platform FROM orders WHERE id = $1",
      [firstOrderId],
    );
    expect(row.rows[0]).toEqual({
      source: "CUSTOMER_MINI",
      member_id: memberId,
      client_platform: "WECHAT_MINI",
    });

    const history = await request(app).get("/api/v1/consumer/me/orders").set(auth(memberToken));
    expect(history.status).toBe(200);
    expect(history.body.data.items).toEqual([
      expect.objectContaining({
        orderId: firstOrderId,
        storeId,
        storeName: "会员测试A店",
        tableNo: "A01",
        status: "CREATED",
        source: "CUSTOMER_MINI",
        itemCount: 1,
        items: [{ goodsName: "招牌拌面", quantity: 1 }],
      }),
    ]);
    expect(history.body.data).toMatchObject({ page: 1, pageSize: 10, total: 1, hasMore: false });

    const otherLogin = await loginWechat("wx-member-c");
    const otherHistory = await request(app)
      .get("/api/v1/consumer/me/orders")
      .set(auth(otherLogin.body.data.memberToken as string));
    expect(otherHistory.status).toBe(200);
    expect(otherHistory.body.data.items).toEqual([]);
    expect(otherHistory.body.data.total).toBe(0);

    // 会员令牌不能调用游客点单接口（两套令牌隔离）
    const wrong = await request(app).get("/api/v1/consumer/session").set(auth(memberToken));
    expect(wrong.status).toBe(401);
  });

  it("登出：重签不带 mid 的会话令牌，桌会话与购物车仍可用；之后下单不再归属会员", async () => {
    const out = await request(app)
      .post("/api/v1/consumer/auth/logout")
      .set(auth(boundGuestToken));
    expect(out.status).toBe(200);
    const newGuestToken = out.body.data.guestToken as string;
    expect(newGuestToken).toBeTruthy();
    const claims = decodeJwt(newGuestToken);
    expect(claims).toMatchObject({ typ: "guest", channel: "WECHAT_MINI" });
    expect(claims.mid).toBeUndefined();
    expect(claims.sessionId).toBe(decodeJwt(boundGuestToken).sessionId);

    const session = await request(app).get("/api/v1/consumer/session").set(auth(newGuestToken));
    expect(session.status).toBe(200);

    const cart = await addCart(newGuestToken);
    expect(cart.status).toBe(200);
    const ordered = await request(app)
      .post("/api/v1/consumer/orders")
      .set(auth(newGuestToken))
      .send({ opId: `auth-logout-${Date.now()}` });
    expect(ordered.status).toBe(201);
    expect(ordered.body.data.order.source).toBe("CUSTOMER_MINI");
    const row = await pool.query<{ member_id: string | null; client_platform: string | null }>(
      "SELECT member_id, client_platform FROM orders WHERE id = $1",
      [ordered.body.data.order.orderId],
    );
    expect(row.rows[0]).toEqual({ member_id: null, client_platform: null });

    // 登出后的订单不算到会员名下
    const history = await request(app).get("/api/v1/consumer/me/orders").set(auth(memberToken));
    expect(history.body.data.total).toBe(1);
    expect(history.body.data.items[0].orderId).toBe(firstOrderId);
  });

  it("扫码携带会员令牌直接绑定 mid；非法 code 返回 401、未开放 provider 返回 400", async () => {
    const resolved = await resolveQr({ partySize: 2, clientPlatform: "WECHAT_MINI" }, memberToken);
    expect(resolved.status).toBe(200);
    const claims = decodeJwt(resolved.body.data.guestToken as string);
    expect(claims).toMatchObject({ typ: "guest", mid: memberId, channel: "WECHAT_MINI" });

    const bad = await loginWechat("bad");
    expect(bad.status).toBe(401);
    expect(bad.body.code).toBe(ERROR_CODES.UNAUTHORIZED);

    const alipay = await request(app)
      .post("/api/v1/consumer/auth/login")
      .send({ provider: "ALIPAY", code: "any" });
    expect(alipay.status).toBe(400);
    expect(alipay.body.code).toBe(ERROR_CODES.VALIDATION_FAILED);
  });

  it("历史订单分页：pageSize=1 时 hasMore 与第二页正确", async () => {
    // 用最初 H5 会话令牌登录绑定后补一单，让该会员有 2 笔订单
    const relogin = await loginWechat("wx-member-a", guestToken);
    expect(relogin.status).toBe(200);
    const secondToken = relogin.body.data.guestToken as string;
    expect(secondToken).toBeTruthy();
    const second = await submitOrder(secondToken);
    expect(second.order.source).toBe("CUSTOMER_QR");

    const page1 = await request(app)
      .get("/api/v1/consumer/me/orders?page=1&pageSize=1")
      .set(auth(memberToken));
    expect(page1.status).toBe(200);
    expect(page1.body.data).toMatchObject({ page: 1, pageSize: 1, total: 2, hasMore: true });
    expect(page1.body.data.items).toHaveLength(1);
    expect(page1.body.data.items[0].orderId).toBe(second.order.orderId);

    const page2 = await request(app)
      .get("/api/v1/consumer/me/orders?page=2&pageSize=1")
      .set(auth(memberToken));
    expect(page2.status).toBe(200);
    expect(page2.body.data).toMatchObject({ page: 2, pageSize: 1, total: 2, hasMore: false });
    expect(page2.body.data.items[0].orderId).toBe(firstOrderId);
  });
});
