/**
 * 集成测试：登录 + 员工账户生命周期（超级管理员建号 / 停用 / 启用 / 注销 / 重置密码 / 本人改密）
 * + refresh token 轮换与吊销。跑在真实 PostgreSQL 测试库（restaurant_test）上。
 */
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { ERROR_CODES, ROLE_CODES } from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
let superEmployeeNo = "";
let testStoreId = "";

beforeAll(async () => {
  await pool.query(
    "TRUNCATE TABLE refresh_tokens, employees, stores, org_closure, org_units RESTART IDENTITY CASCADE",
  );
  await pool.query("ALTER SEQUENCE employee_no_seq RESTART WITH 10000000001");
  const hq = await seedHq();
  const unit = await pool.query<{ id: string }>(
    `INSERT INTO org_units (code, name, type, parent_id, status)
     VALUES ('AUTH_STORE', '认证测试门店', 'STORE', $1, 'ACTIVE') RETURNING id`,
    [hq.id],
  );
  const store = await pool.query<{ id: string }>(
    `INSERT INTO stores (org_unit_id, name, status) VALUES ($1, '认证测试门店', 'ACTIVE') RETURNING id`,
    [unit.rows[0]!.id],
  );
  testStoreId = store.rows[0]!.id;
  const seeded = await seedSuperAdmin();
  superEmployeeNo = seeded.employeeNo;
  // 真实场景：超管早已改过初始密码。标记为已改密，避免强制改密硬拦影响本文件的管理接口测试；
  // "未改密被硬拦"单独用新建员工验证。
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [
    superEmployeeNo,
  ]);
});

interface LoggedIn {
  agent: ReturnType<typeof request.agent>;
  accessToken: string;
  userId: string;
  /** Set-Cookie 首段（rm_refresh_token=...），用于直接验证 refresh 行为 */
  cookie: string;
}

async function login(employeeNo: string, password: string): Promise<LoggedIn> {
  const agent = request.agent(app);
  const res = await agent.post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200) throw new Error(`login failed: ${res.status} ${JSON.stringify(res.body)}`);
  return {
    agent,
    accessToken: res.body.data.accessToken as string,
    userId: res.body.data.user.id as string,
    cookie: res.headers["set-cookie"]?.[0]?.split(";")[0] ?? "",
  };
}

async function loginSuper(): Promise<LoggedIn> {
  return login(superEmployeeNo, SUPER_PASSWORD);
}

let phoneSeq = 13900000000;
function nextPhone(): string {
  phoneSeq += 1;
  return String(phoneSeq);
}

async function createEmployee(
  superLogin: LoggedIn,
  overrides: Record<string, unknown> = {},
): Promise<{ id: string; employeeNo: string; raw: Record<string, unknown> }> {
  const res = await superLogin.agent
    .post("/api/v1/employees")
    .set("Authorization", `Bearer ${superLogin.accessToken}`)
    .send({
      name: "张三",
      phone: nextPhone(),
      gender: "MALE",
      roles: [ROLE_CODES.STAFF],
      storeId: testStoreId,
      hireDate: "2026-12-19",
      monthlySalary: 5000.5,
      bankCardNo: "6222021234567890",
      bankName: "中国工商银行",
      initialPassword: "Init@123456",
      ...overrides,
    });
  expect(res.status).toBe(201);
  return {
    id: res.body.data.id as string,
    employeeNo: res.body.data.employeeNo as string,
    raw: res.body.data as Record<string, unknown>,
  };
}

describe("登录", () => {
  it("超管用工号+初始密码登录：返回 access token 与身份，refresh token 只在 HttpOnly Cookie", async () => {
    const agent = request.agent(app);
    const res = await agent
      .post("/api/v1/auth/login")
      .send({ employeeNo: superEmployeeNo, password: SUPER_PASSWORD });

    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    expect(typeof res.body.data.accessToken).toBe("string");
    expect(res.body.data.user).toMatchObject({
      employeeNo: superEmployeeNo,
      name: "超级管理员",
      roles: [ROLE_CODES.SUPER_ADMIN],
      status: "ACTIVE",
    });
    // 响应体不含密码/薪资等敏感字段，也不含 refresh token 明文
    expect(JSON.stringify(res.body)).not.toMatch(/password|monthlySalary|bankCardNo/);
    expect(JSON.stringify(res.body.data)).not.toContain("refreshToken");
    const setCookie = res.headers["set-cookie"]?.[0] ?? "";
    expect(setCookie).toContain("rm_refresh_token=");
    expect(setCookie).toContain("HttpOnly");
  });

  it("工号不存在与密码错误返回同一提示（防枚举）", async () => {
    const wrongPwd = await request(app)
      .post("/api/v1/auth/login")
      .send({ employeeNo: superEmployeeNo, password: "WrongPass123" });
    const noUser = await request(app)
      .post("/api/v1/auth/login")
      .send({ employeeNo: "10000009999", password: "WrongPass123" });

    expect(wrongPwd.status).toBe(401);
    expect(wrongPwd.body).toEqual({ code: ERROR_CODES.UNAUTHORIZED, data: null, message: "工号或密码错误" });
    expect(noUser.status).toBe(401);
    expect(noUser.body).toEqual(wrongPwd.body);
  });

  it("工号格式不合法：400 业务码 40001，message 承载字段级错误", async () => {
    const res = await request(app).post("/api/v1/auth/login").send({ employeeNo: "123", password: "x" });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(ERROR_CODES.VALIDATION_FAILED);
    expect(res.body.data).toBeNull();
    expect(res.body.message).toContain("工号");
  });

  it("/auth/me 需携带 Bearer 令牌", async () => {
    const noAuth = await request(app).get("/api/v1/auth/me");
    expect(noAuth.status).toBe(401);

    const superLogin = await loginSuper();
    const me = await superLogin.agent
      .get("/api/v1/auth/me")
      .set("Authorization", `Bearer ${superLogin.accessToken}`);
    expect(me.status).toBe(200);
    expect(me.body.data.employeeNo).toBe(superEmployeeNo);
  });
});

describe("员工管理：仅超级管理员", () => {
  it("未登录 401；普通员工访问管理接口 403", async () => {
    const anon = await request(app).get("/api/v1/employees");
    expect(anon.status).toBe(401);

    const superLogin = await loginSuper();
    const staff = await createEmployee(superLogin);
    const staffLogin = await login(staff.employeeNo, "Init@123456");
    // 先改密，避免被"强制改密"拦截遮住本用例要验证的角色权限
    await request(app)
      .post("/api/v1/auth/change-password")
      .set("Authorization", `Bearer ${staffLogin.accessToken}`)
      .send({ oldPassword: "Init@123456", newPassword: "RoleTest@123456" });
    const staffVerified = await login(staff.employeeNo, "RoleTest@123456");

    const list = await staffVerified.agent
      .get("/api/v1/employees")
      .set("Authorization", `Bearer ${staffVerified.accessToken}`);
    expect(list.status).toBe(403);
    expect(list.body).toEqual({ code: ERROR_CODES.FORBIDDEN, data: null, message: "无权限执行此操作" });

    const create = await staffLogin.agent
      .post("/api/v1/employees")
      .set("Authorization", `Bearer ${staffLogin.accessToken}`)
      .send({});
    expect(create.status).toBe(403);
  });

  it("超管创建员工：系统生成 11 位唯一工号，档案字段完整落库", async () => {
    const superLogin = await loginSuper();
    const first = await createEmployee(superLogin, { name: "李四" });
    const second = await createEmployee(superLogin, { name: "王五" });

    expect(first.employeeNo).toMatch(/^\d{11}$/);
    expect(second.employeeNo).toMatch(/^\d{11}$/);
    expect(first.employeeNo).not.toBe(second.employeeNo);

    expect(first.raw).toMatchObject({
      name: "李四",
      gender: "MALE",
      roles: [ROLE_CODES.STAFF],
      hireDate: "2026-12-19",
      monthlySalary: 5000.5,
      bankCardNo: "6222021234567890",
      bankName: "中国工商银行",
      status: "ACTIVE",
      mustChangePassword: true,
      leftDate: null,
    });
  });

  it("手机号唯一：重复手机号 409 冲突", async () => {
    const superLogin = await loginSuper();
    const phone = nextPhone();
    await createEmployee(superLogin, { phone });

    const dup = await superLogin.agent
      .post("/api/v1/employees")
      .set("Authorization", `Bearer ${superLogin.accessToken}`)
      .send({
        name: "重号",
        phone,
        roles: [ROLE_CODES.STAFF],
        storeId: testStoreId,
        hireDate: "2026-12-19",
        monthlySalary: 4000,
        initialPassword: "Init@123456",
      });
    expect(dup.status).toBe(409);
    expect(dup.body).toEqual({
      code: ERROR_CODES.CONFLICT,
      data: null,
      message: "手机号已被其他员工使用",
    });
  });

  it("创建入参校验：密码策略 / 薪资 / 工号格式由共享 schema 守住", async () => {
    const superLogin = await loginSuper();
    const res = await superLogin.agent
      .post("/api/v1/employees")
      .set("Authorization", `Bearer ${superLogin.accessToken}`)
      .send({
        name: "不合规",
        phone: nextPhone(),
        roles: [ROLE_CODES.STAFF],
        storeId: testStoreId,
        hireDate: "2026-12-19",
        monthlySalary: -1,
        initialPassword: "123",
      });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(ERROR_CODES.VALIDATION_FAILED);
  });

  it("列表：分页 + 关键字 + 状态筛选，且不返回密码哈希", async () => {
    const superLogin = await loginSuper();
    const target = await createEmployee(superLogin, { name: "搜索目标员工" });

    const res = await superLogin.agent
      .get("/api/v1/employees")
      .query({ page: 1, pageSize: 10, keyword: "搜索目标" })
      .set("Authorization", `Bearer ${superLogin.accessToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.total).toBe(1);
    expect(res.body.data.list[0]).toMatchObject({ id: target.id, name: "搜索目标员工" });
    expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|scrypt/);
  });

  it("修改档案：可改手机号/薪资/工资卡/角色；工号不可改", async () => {
    const superLogin = await loginSuper();
    const staff = await createEmployee(superLogin);
    const res = await superLogin.agent
      .patch(`/api/v1/employees/${staff.id}`)
      .set("Authorization", `Bearer ${superLogin.accessToken}`)
      .send({
        name: "改名后",
        monthlySalary: 8800,
        bankCardNo: "6228480000000001",
        bankName: "中国农业银行",
        reminder: undefined,
        remark: "补录银行卡",
        roles: [ROLE_CODES.MANAGER],
      });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      employeeNo: staff.employeeNo,
      name: "改名后",
      monthlySalary: 8800,
      bankCardNo: "6228480000000001",
      bankName: "中国农业银行",
      remark: "补录银行卡",
      roles: [ROLE_CODES.MANAGER],
    });
  });
});

describe("账户生命周期：停用 / 启用 / 注销 / 重置密码", () => {
  it("停用后：不能登录（403）、旧 access token 立即失效（401）；启用后可重新登录", async () => {
    const superLogin = await loginSuper();
    const staff = await createEmployee(superLogin);
    const staffLogin = await login(staff.employeeNo, "Init@123456");

    const disable = await superLogin.agent
      .post(`/api/v1/employees/${staff.id}/disable`)
      .set("Authorization", `Bearer ${superLogin.accessToken}`);
    expect(disable.status).toBe(200);
    expect(disable.body.data.status).toBe("DISABLED");

    const loginBlocked = await request(app)
      .post("/api/v1/auth/login")
      .send({ employeeNo: staff.employeeNo, password: "Init@123456" });
    expect(loginBlocked.status).toBe(403);
    expect(loginBlocked.body).toEqual({
      code: ERROR_CODES.FORBIDDEN,
      data: null,
      message: "账户已停用，请联系管理员",
    });

    const tokenBlocked = await staffLogin.agent
      .get("/api/v1/auth/me")
      .set("Authorization", `Bearer ${staffLogin.accessToken}`);
    expect(tokenBlocked.status).toBe(401);

    // 停用后 refresh 也失效（用该员工登录时的 Cookie 刷新）
    const refreshBlocked = await request(app).post("/api/v1/auth/refresh").set("Cookie", staffLogin.cookie);
    expect(refreshBlocked.status).toBe(401);

    const enable = await superLogin.agent
      .post(`/api/v1/employees/${staff.id}/enable`)
      .set("Authorization", `Bearer ${superLogin.accessToken}`);
    expect(enable.status).toBe(200);
    expect(enable.body.data.status).toBe("ACTIVE");

    const relogin = await login(staff.employeeNo, "Init@123456");
    expect(relogin.accessToken).toBeTruthy();
  });

  it("不能停用或注销自己", async () => {
    const superLogin = await loginSuper();
    const disableSelf = await superLogin.agent
      .post(`/api/v1/employees/${superLogin.userId}/disable`)
      .set("Authorization", `Bearer ${superLogin.accessToken}`);
    expect(disableSelf.status).toBe(400);
    expect(disableSelf.body.message).toBe("不能停用当前登录的账户");

    const cancelSelf = await superLogin.agent
      .post(`/api/v1/employees/${superLogin.userId}/cancel`)
      .set("Authorization", `Bearer ${superLogin.accessToken}`);
    expect(cancelSelf.status).toBe(400);
    expect(cancelSelf.body.message).toBe("不能注销当前登录的账户");
  });

  it("注销：终态不可恢复（不可启用、不可登录），记录离职日期", async () => {
    const superLogin = await loginSuper();
    const staff = await createEmployee(superLogin);

    const cancel = await superLogin.agent
      .post(`/api/v1/employees/${staff.id}/cancel`)
      .set("Authorization", `Bearer ${superLogin.accessToken}`);
    expect(cancel.status).toBe(200);
    expect(cancel.body.data.status).toBe("CANCELLED");
    expect(cancel.body.data.leftDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    const enable = await superLogin.agent
      .post(`/api/v1/employees/${staff.id}/enable`)
      .set("Authorization", `Bearer ${superLogin.accessToken}`);
    expect(enable.status).toBe(400);
    expect(enable.body.message).toBe("已注销的员工不可恢复");

    const loginBlocked = await request(app)
      .post("/api/v1/auth/login")
      .send({ employeeNo: staff.employeeNo, password: "Init@123456" });
    expect(loginBlocked.status).toBe(403);
    expect(loginBlocked.body.message).toBe("账户已注销，请联系管理员");
  });

  it("重置密码：强制改密 + 旧密码失效 + 旧会话失效；新密码可登录", async () => {
    const superLogin = await loginSuper();
    const staff = await createEmployee(superLogin);
    const staffLogin = await login(staff.employeeNo, "Init@123456");

    const reset = await superLogin.agent
      .post(`/api/v1/employees/${staff.id}/reset-password`)
      .set("Authorization", `Bearer ${superLogin.accessToken}`)
      .send({ newPassword: "Reset@123456" });
    expect(reset.status).toBe(200);
    expect(reset.body.data.mustChangePassword).toBe(true);

    const oldPwd = await request(app)
      .post("/api/v1/auth/login")
      .send({ employeeNo: staff.employeeNo, password: "Init@123456" });
    expect(oldPwd.status).toBe(401);

    const oldToken = await staffLogin.agent
      .get("/api/v1/auth/me")
      .set("Authorization", `Bearer ${staffLogin.accessToken}`);
    expect(oldToken.status).toBe(401);

    const relogin = await login(staff.employeeNo, "Reset@123456");
    expect(relogin.accessToken).toBeTruthy();
  });

  it("本人改密：原密码错误 400；成功后 mustChangePassword 置 false", async () => {
    const superLogin = await loginSuper();
    const staff = await createEmployee(superLogin);
    const staffLogin = await login(staff.employeeNo, "Init@123456");

    const wrong = await staffLogin.agent
      .post("/api/v1/auth/change-password")
      .set("Authorization", `Bearer ${staffLogin.accessToken}`)
      .send({ oldPassword: "WrongOld123", newPassword: "NewPass@123456" });
    expect(wrong.status).toBe(400);
    expect(wrong.body.message).toBe("原密码不正确");

    const ok = await staffLogin.agent
      .post("/api/v1/auth/change-password")
      .set("Authorization", `Bearer ${staffLogin.accessToken}`)
      .send({ oldPassword: "Init@123456", newPassword: "NewPass@123456" });
    expect(ok.status).toBe(200);

    const me = await staffLogin.agent
      .get("/api/v1/auth/me")
      .set("Authorization", `Bearer ${staffLogin.accessToken}`);
    expect(me.status).toBe(200);
    expect(me.body.data.mustChangePassword).toBe(false);

    const relogin = await login(staff.employeeNo, "NewPass@123456");
    expect(relogin.accessToken).toBeTruthy();
  });

  it("本人改密：不传原密码也能改（移动端口径，凭登录态）；新密码与当前密码相同仍 400", async () => {
    const superLogin = await loginSuper();
    const staff = await createEmployee(superLogin);
    const staffLogin = await login(staff.employeeNo, "Init@123456");

    // 与当前密码相同：即使不传 oldPassword，也要拦住（否则等于没设防）
    const same = await staffLogin.agent
      .post("/api/v1/auth/change-password")
      .set("Authorization", `Bearer ${staffLogin.accessToken}`)
      .send({ newPassword: "Init@123456" });
    expect(same.status).toBe(400);
    expect(same.body.message).toBe("新密码不能与原密码相同");

    // 移动端 App 已不再收集原密码：只传新密码即可完成（含强制改密场景）
    const ok = await staffLogin.agent
      .post("/api/v1/auth/change-password")
      .set("Authorization", `Bearer ${staffLogin.accessToken}`)
      .send({ newPassword: "NoOldPass@123456" });
    expect(ok.status).toBe(200);

    const me = await staffLogin.agent
      .get("/api/v1/auth/me")
      .set("Authorization", `Bearer ${staffLogin.accessToken}`);
    expect(me.body.data.mustChangePassword).toBe(false);

    expect((await login(staff.employeeNo, "NoOldPass@123456")).accessToken).toBeTruthy();
    // 旧密码彻底失效
    const oldLogin = await request(app)
      .post("/api/v1/auth/login")
      .send({ employeeNo: staff.employeeNo, password: "Init@123456" });
    expect(oldLogin.status).toBe(401);
  });
});

describe("refresh token 轮换与登出", () => {
  it("刷新下发新 access token 并轮换 Cookie；旧 refresh token 立即失效；登出后失效", async () => {
    const loginRes = await request(app)
      .post("/api/v1/auth/login")
      .send({ employeeNo: superEmployeeNo, password: SUPER_PASSWORD });
    const cookie1 = loginRes.headers["set-cookie"]?.[0]?.split(";")[0] ?? "";
    expect(cookie1).toContain("rm_refresh_token=");

    const r1 = await request(app).post("/api/v1/auth/refresh").set("Cookie", cookie1);
    expect(r1.status).toBe(200);
    expect(typeof r1.body.data.accessToken).toBe("string");
    const cookie2 = r1.headers["set-cookie"]?.[0]?.split(";")[0] ?? "";
    expect(cookie2).toContain("rm_refresh_token=");
    expect(cookie2).not.toBe(cookie1);

    // 旧 refresh token 复用：轮换后已吊销，必须 401
    const reuse = await request(app).post("/api/v1/auth/refresh").set("Cookie", cookie1);
    expect(reuse.status).toBe(401);
    expect(reuse.body.code).toBe(ERROR_CODES.REFRESH_TOKEN_INVALID);

    // 登出后新 Cookie 也失效
    const logout = await request(app).post("/api/v1/auth/logout").set("Cookie", cookie2);
    expect(logout.status).toBe(200);
    const afterLogout = await request(app).post("/api/v1/auth/refresh").set("Cookie", cookie2);
    expect(afterLogout.status).toBe(401);
    expect(afterLogout.body.code).toBe(ERROR_CODES.REFRESH_TOKEN_INVALID);
  });

  it("无 Cookie 刷新：401 业务码 40102", async () => {
    const res = await request(app).post("/api/v1/auth/refresh");
    expect(res.status).toBe(401);
    expect(res.body).toEqual({
      code: ERROR_CODES.REFRESH_TOKEN_INVALID,
      data: null,
      message: "登录已失效，请重新登录",
    });
  });

  it("并发刷新同一 refresh token：事务条件吊销只允许一次成功，竞态重放吊销家族", async () => {
    const loginRes = await request(app)
      .post("/api/v1/auth/login")
      .send({ employeeNo: superEmployeeNo, password: SUPER_PASSWORD });
    const cookie = loginRes.headers["set-cookie"]?.[0]?.split(";")[0] ?? "";

    const [a, b] = await Promise.all([
      request(app).post("/api/v1/auth/refresh").set("Cookie", cookie),
      request(app).post("/api/v1/auth/refresh").set("Cookie", cookie),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 401]);
    const winner = a.status === 200 ? a : b;
    const newCookie = winner.headers["set-cookie"]?.[0]?.split(";")[0] ?? "";
    expect(newCookie).toContain("rm_refresh_token=");

    // 失败方按重放吊销整个家族，即使成功方拿到的新 refresh token 也不能再用
    const after = await request(app).post("/api/v1/auth/refresh").set("Cookie", newCookie);
    expect(after.status).toBe(401);
    expect(after.body.code).toBe(ERROR_CODES.REFRESH_TOKEN_INVALID);
  });

  it("重放检测：已轮换的旧 token 复用时吊销整个家族，连新 token 一起失效", async () => {
    const loginRes = await request(app)
      .post("/api/v1/auth/login")
      .send({ employeeNo: superEmployeeNo, password: SUPER_PASSWORD });
    const cookie1 = loginRes.headers["set-cookie"]?.[0]?.split(";")[0] ?? "";

    // 正常轮换 → 得到同家族的新 token
    const r1 = await request(app).post("/api/v1/auth/refresh").set("Cookie", cookie1);
    expect(r1.status).toBe(200);
    const cookie2 = r1.headers["set-cookie"]?.[0]?.split(";")[0] ?? "";

    // 盗用旧 token 重放 → 触发全族吊销
    const replay = await request(app).post("/api/v1/auth/refresh").set("Cookie", cookie1);
    expect(replay.status).toBe(401);
    expect(replay.body.code).toBe(ERROR_CODES.REFRESH_TOKEN_INVALID);

    // 新 token 也在同一家族，被连带吊销
    const newTokenBlocked = await request(app).post("/api/v1/auth/refresh").set("Cookie", cookie2);
    expect(newTokenBlocked.status).toBe(401);
    expect(newTokenBlocked.body.code).toBe(ERROR_CODES.REFRESH_TOKEN_INVALID);
  });
});

describe("强制改密硬拦（防绕过前端守卫）", () => {
  it("新建员工（未改密）可登录与改密，但禁止调用业务接口；改密后放行", async () => {
    const superLogin = await loginSuper();
    const created = await createEmployee(superLogin, { initialPassword: "First@123456" });
    const staffLogin = await login(created.employeeNo, "First@123456");

    // 未改密：鉴权自身接口放行（/me、改密）
    const me = await request(app)
      .get("/api/v1/auth/me")
      .set("Authorization", `Bearer ${staffLogin.accessToken}`);
    expect(me.status).toBe(200);
    expect(me.body.data.mustChangePassword).toBe(true);

    // 未改密：业务接口被硬拦 403 + PASSWORD_CHANGE_REQUIRED
    const blocked = await request(app)
      .get("/api/v1/employees")
      .set("Authorization", `Bearer ${staffLogin.accessToken}`);
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe(ERROR_CODES.PASSWORD_CHANGE_REQUIRED);

    // 本人改密后 mustChangePassword 置 false
    const changed = await request(app)
      .post("/api/v1/auth/change-password")
      .set("Authorization", `Bearer ${staffLogin.accessToken}`)
      .send({ oldPassword: "First@123456", newPassword: "Changed@123456" });
    expect(changed.status).toBe(200);

    // 改密后重新登录，业务接口不再被强制改密拦截（该员工是 STAFF，会被角色拦 403，但不是 40301）
    const relogin = await login(created.employeeNo, "Changed@123456");
    const afterChange = await request(app)
      .get("/api/v1/employees")
      .set("Authorization", `Bearer ${relogin.accessToken}`);
    expect(afterChange.status).toBe(403);
    expect(afterChange.body.code).toBe(ERROR_CODES.FORBIDDEN); // 角色不足，而非未改密
  });
});
