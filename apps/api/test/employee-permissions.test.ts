/**
 * 集成测试：成员账号的账号级权限例外（角色基线 ∪ 额外授予 − 收回）。
 *
 * 覆盖：
 * - 建档时配置例外 → 登录下发的 permissions 已叠加；
 * - 独立接口覆盖式修改 → 下一次请求立即按新权限准入（不重新登录、不等令牌过期）；
 * - 同角色两个账号，一个收回权限后 403、另一个仍 200；
 * - 写入校验：无效码 / 同码既给又收 / 授予 employee:manage / 超管配例外 / 改自己账号 / 已注销账号。
 *
 * 跑在真实 PostgreSQL 测试库（restaurant_test）上，文件串行执行。
 */
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { PERMISSIONS, ROLE_CODES } from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
const INIT_PASSWORD = "Init@123456";
const ACTIVE_PASSWORD = "Active@123456";

let superToken = "";
let superEmployeeNo = "";
let storeId = "";
let phoneSeq = 13950000000;

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

async function login(employeeNo: string, password: string): Promise<string> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200)
    throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data.accessToken as string;
}

/** 建号 → 首登改密 → 用新密码登录，返回可用令牌 */
async function createActiveEmployee(input: {
  name: string;
  role: string;
  grants?: string[];
  revokes?: string[];
}): Promise<{ id: string; employeeNo: string; token: string }> {
  phoneSeq += 1;
  const created = await request(app)
    .post("/api/v1/employees")
    .set(auth(superToken))
    .send({
      name: input.name,
      phone: String(phoneSeq),
      roles: [input.role],
      storeId,
      hireDate: "2026-01-01",
      monthlySalary: 8000,
      initialPassword: INIT_PASSWORD,
      ...(input.grants ? { permissionGrants: input.grants } : {}),
      ...(input.revokes ? { permissionRevokes: input.revokes } : {}),
    });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const employeeNo = created.body.data.employeeNo as string;
  const first = await login(employeeNo, INIT_PASSWORD);
  const changed = await request(app)
    .post("/api/v1/auth/change-password")
    .set(auth(first))
    .send({ oldPassword: INIT_PASSWORD, newPassword: ACTIVE_PASSWORD });
  expect(changed.status).toBe(200);
  return {
    id: created.body.data.id as string,
    employeeNo,
    token: await login(employeeNo, ACTIVE_PASSWORD),
  };
}

beforeAll(async () => {
  await pool.query(
    "TRUNCATE TABLE order_items, orders, store_goods, goods_scope, goods, categories, stores, org_closure, org_units, refresh_tokens, employees RESTART IDENTITY CASCADE",
  );
  await pool.query("ALTER SEQUENCE employee_no_seq RESTART WITH 10000000001");
  const hq = await seedHq();
  const unit = await pool.query<{ id: string }>(
    `INSERT INTO org_units (code, name, type, parent_id, status)
     VALUES ('PERM_STORE', '权限例外测试店', 'STORE', $1, 'ACTIVE') RETURNING id`,
    [hq.id],
  );
  const store = await pool.query<{ id: string }>(
    `INSERT INTO stores (org_unit_id, name, status) VALUES ($1, '权限例外测试店', 'ACTIVE') RETURNING id`,
    [unit.rows[0]!.id],
  );
  storeId = store.rows[0]!.id;
  const seeded = await seedSuperAdmin();
  superEmployeeNo = seeded.employeeNo;
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [
    superEmployeeNo,
  ]);
  superToken = await login(superEmployeeNo, SUPER_PASSWORD);
});

describe("账号级权限例外：生效", () => {
  it("建档时授予 report:sales:read：员工登录后即拥有该权限，可读销售报表", async () => {
    const staff = await createActiveEmployee({
      name: "临时报表员",
      role: ROLE_CODES.STAFF,
      grants: [PERMISSIONS.REPORT_SALES_READ],
    });

    const me = await request(app).get("/api/v1/auth/me").set(auth(staff.token));
    expect(me.status).toBe(200);
    expect(me.body.data.permissions).toContain(PERMISSIONS.REPORT_SALES_READ);

    const report = await request(app).get("/api/v1/reports/sales").set(auth(staff.token));
    expect(report.status, JSON.stringify(report.body)).toBe(200);
  });

  it("同角色的两个经理：一个收回报表权限后 403，另一个仍 200", async () => {
    const revoked = await createActiveEmployee({
      name: "被收回的经理",
      role: ROLE_CODES.MANAGER,
      revokes: [PERMISSIONS.REPORT_SALES_READ],
    });
    const normal = await createActiveEmployee({ name: "正常经理", role: ROLE_CODES.MANAGER });

    expect((await request(app).get("/api/v1/reports/sales").set(auth(revoked.token))).status).toBe(
      403,
    );
    expect((await request(app).get("/api/v1/reports/sales").set(auth(normal.token))).status).toBe(
      200,
    );
  });

  it("独立接口覆盖式保存后立即生效：下一次请求就按新集合准入，无需重新登录", async () => {
    const staff = await createActiveEmployee({ name: "待授权员工", role: ROLE_CODES.STAFF });

    // 授权前 403
    expect((await request(app).get("/api/v1/reports/sales").set(auth(staff.token))).status).toBe(
      403,
    );

    const saved = await request(app)
      .put(`/api/v1/employees/${staff.id}/permissions`)
      .set(auth(superToken))
      .send({ grants: [PERMISSIONS.REPORT_SALES_READ], revokes: [] });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.data.grants).toEqual([PERMISSIONS.REPORT_SALES_READ]);
    expect(saved.body.data.effective).toContain(PERMISSIONS.REPORT_SALES_READ);

    // 同一个旧令牌：服务端按最新配置判定，立刻 200
    expect((await request(app).get("/api/v1/reports/sales").set(auth(staff.token))).status).toBe(
      200,
    );

    // 再收回：立刻回到 403
    const cleared = await request(app)
      .put(`/api/v1/employees/${staff.id}/permissions`)
      .set(auth(superToken))
      .send({ grants: [], revokes: [] });
    expect(cleared.status).toBe(200);
    expect((await request(app).get("/api/v1/reports/sales").set(auth(staff.token))).status).toBe(
      403,
    );
  });

  it("权限明细：角色基线 / 例外 / 生效集合三口径一次给全", async () => {
    const manager = await createActiveEmployee({
      name: "权限明细经理",
      role: ROLE_CODES.MANAGER,
      revokes: [PERMISSIONS.REPORT_SALES_READ],
    });
    const res = await request(app)
      .get(`/api/v1/employees/${manager.id}/permissions`)
      .set(auth(superToken));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.rolePermissions).toContain(PERMISSIONS.REPORT_SALES_READ);
    expect(res.body.data.revokes).toEqual([PERMISSIONS.REPORT_SALES_READ]);
    expect(res.body.data.effective).not.toContain(PERMISSIONS.REPORT_SALES_READ);
  });

  it("例外总览与角色基线预览接口可用", async () => {
    const overrides = await request(app).get("/api/v1/rbac/overrides").set(auth(superToken));
    expect(overrides.status).toBe(200);
    expect(overrides.body.data.length).toBeGreaterThan(0);

    const baseline = await request(app)
      .post("/api/v1/rbac/role-permissions")
      .set(auth(superToken))
      .send({ roles: [ROLE_CODES.STAFF] });
    expect(baseline.status).toBe(200);
    // 员工基线里没有报表读取权（该权来自门店管理层/财务），建档时应作为「额外授予」
    expect(baseline.body.data.permissions).not.toContain(PERMISSIONS.REPORT_SALES_READ);
  });
});

describe("账号级权限例外：写入校验", () => {
  async function createStaff(name: string): Promise<{ id: string; token: string }> {
    const staff = await createActiveEmployee({ name, role: ROLE_CODES.STAFF });
    return { id: staff.id, token: staff.token };
  }

  it("同一权限码既授予又收回 → 400", async () => {
    const staff = await createStaff("冲突校验");
    const res = await request(app)
      .put(`/api/v1/employees/${staff.id}/permissions`)
      .set(auth(superToken))
      .send({ grants: [PERMISSIONS.REPORT_SALES_READ], revokes: [PERMISSIONS.REPORT_SALES_READ] });
    expect(res.status).toBe(400);
    expect(res.body.message).toContain("既授予又收回");
  });

  it("employee:manage 不可作为账号例外授予 → 400（防自我提权）", async () => {
    const staff = await createStaff("提权校验");
    const res = await request(app)
      .put(`/api/v1/employees/${staff.id}/permissions`)
      .set(auth(superToken))
      .send({ grants: [PERMISSIONS.EMPLOYEE_MANAGE], revokes: [] });
    expect(res.status).toBe(400);
    expect(res.body.message).toContain("员工管理");
  });

  it("无效权限码 → 400", async () => {
    const staff = await createStaff("无效码校验");
    const res = await request(app)
      .put(`/api/v1/employees/${staff.id}/permissions`)
      .set(auth(superToken))
      .send({ grants: ["not:a:permission"], revokes: [] });
    expect(res.status).toBe(400);
  });

  it("超管账号不允许配置例外 → 400", async () => {
    phoneSeq += 1;
    const created = await request(app)
      .post("/api/v1/employees")
      .set(auth(superToken))
      .send({
        name: "第二超管",
        phone: String(phoneSeq),
        roles: [ROLE_CODES.SUPER_ADMIN],
        hireDate: "2026-01-01",
        monthlySalary: 9000,
        initialPassword: INIT_PASSWORD,
      });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const res = await request(app)
      .put(`/api/v1/employees/${created.body.data.id}/permissions`)
      .set(auth(superToken))
      .send({ grants: [PERMISSIONS.REPORT_SALES_READ], revokes: [] });
    expect(res.status).toBe(400);
    expect(res.body.message).toContain("超级管理员");
  });

  it("不能修改自己账号的权限例外 → 400（防自锁）", async () => {
    const me = await request(app).get("/api/v1/auth/me").set(auth(superToken));
    const res = await request(app)
      .put(`/api/v1/employees/${me.body.data.id}/permissions`)
      .set(auth(superToken))
      .send({ grants: [], revokes: [] });
    expect(res.status).toBe(400);
    expect(res.body.message).toContain("自己");
  });

  it("已注销账号不可再调整权限例外 → 400", async () => {
    const staff = await createStaff("注销校验");
    const cancelled = await request(app)
      .post(`/api/v1/employees/${staff.id}/cancel`)
      .set(auth(superToken));
    expect(cancelled.status).toBe(200);
    const res = await request(app)
      .put(`/api/v1/employees/${staff.id}/permissions`)
      .set(auth(superToken))
      .send({ grants: [PERMISSIONS.REPORT_SALES_READ], revokes: [] });
    expect(res.status).toBe(400);
    expect(res.body.message).toContain("注销");
  });

  it("建档时直接给超管角色配例外 → 400", async () => {
    phoneSeq += 1;
    const res = await request(app)
      .post("/api/v1/employees")
      .set(auth(superToken))
      .send({
        name: "超管例外",
        phone: String(phoneSeq),
        roles: [ROLE_CODES.SUPER_ADMIN],
        hireDate: "2026-01-01",
        monthlySalary: 9000,
        permissionGrants: [PERMISSIONS.REPORT_SALES_READ],
        initialPassword: INIT_PASSWORD,
      });
    expect(res.status).toBe(400);
    expect(res.body.message).toContain("超级管理员");
  });
});
