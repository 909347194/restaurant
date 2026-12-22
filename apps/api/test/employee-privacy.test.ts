/**
 * 集成测试：员工隐私字段与访问控制（见 docs/design/2026-12-20-员工隐私字段与访问控制.md）。
 *
 * 覆盖：
 * - 新字段（微信/邮箱/身份证号/现住址/紧急联系人）的读写与校验；
 * - 身份证号、银行卡号落库为 AES-256-GCM 密文（v1:），接口透明明文；
 * - 超管列表只回脱敏摘要：*Masked 正确、无任何明文隐私键/值；
 * - 超管详情明文；非超管看列表/详情/改档案一律 403；
 * - GET /employees/me：任意已登录员工只看自己（明文、无内部备注/权限例外），未登录 401；
 * - 财务发薪名册：全店财务 200 明文、白名单财务仅见白名单门店且越界 403、其他角色 403、财务只读；
 * - 档案变更写 EMPLOYEE_CHANGE 审计日志，且日志里绝不出现手机号/银行卡号等明文。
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
let storeAId = "";
let storeBId = "";
let phoneSeq = 0;

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

function nextPhone(): string {
  phoneSeq += 1;
  return `139${String(phoneSeq).padStart(8, "0")}`;
}

/** 按 GB 11643 生成合法校验位：前 17 位 + 校验码 */
function idCardWithCheck(first17: string): string {
  const weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  const codes = "10X98765432";
  const sum = weights.reduce((acc, w, i) => acc + w * Number(first17[i]), 0);
  return first17 + codes[sum % 11];
}

const ID_CARD_A = idCardWithCheck("42010619900307123");
const ID_CARD_B = idCardWithCheck("42010619920815001");
const BANK_CARD_A = "6222020200112233445";

async function login(employeeNo: string, password: string): Promise<string> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200)
    throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data.accessToken as string;
}

type EmployeeSeed = {
  name: string;
  roles: string[];
  storeId?: string | null;
  scopeStoreIds?: string[];
  phone?: string;
  wechat?: string | null;
  email?: string | null;
  idCardNo?: string | null;
  address?: string | null;
  emergencyContactName?: string | null;
  emergencyContactPhone?: string | null;
  bankCardNo?: string | null;
  bankName?: string | null;
  remark?: string | null;
  monthlySalary?: number;
};

/** 超管建档，返回档案明文（含 id / employeeNo） */
async function createEmployee(input: EmployeeSeed): Promise<Record<string, unknown>> {
  const created = await request(app)
    .post("/api/v1/employees")
    .set(auth(superToken))
    .send({
      name: input.name,
      phone: input.phone ?? nextPhone(),
      roles: input.roles,
      ...(input.storeId !== undefined ? { storeId: input.storeId } : {}),
      ...(input.scopeStoreIds ? { scopeStoreIds: input.scopeStoreIds } : {}),
      ...(input.wechat !== undefined ? { wechat: input.wechat } : {}),
      ...(input.email !== undefined ? { email: input.email } : {}),
      ...(input.idCardNo !== undefined ? { idCardNo: input.idCardNo } : {}),
      ...(input.address !== undefined ? { address: input.address } : {}),
      ...(input.emergencyContactName !== undefined
        ? { emergencyContactName: input.emergencyContactName }
        : {}),
      ...(input.emergencyContactPhone !== undefined
        ? { emergencyContactPhone: input.emergencyContactPhone }
        : {}),
      ...(input.bankCardNo !== undefined ? { bankCardNo: input.bankCardNo } : {}),
      ...(input.bankName !== undefined ? { bankName: input.bankName } : {}),
      ...(input.remark !== undefined ? { remark: input.remark } : {}),
      hireDate: "2026-01-01",
      monthlySalary: input.monthlySalary ?? 8000,
      initialPassword: INIT_PASSWORD,
    });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return created.body.data as Record<string, unknown>;
}

/** 首登改密后拿到可用业务令牌 */
async function activate(employeeNo: string): Promise<string> {
  const first = await login(employeeNo, INIT_PASSWORD);
  const changed = await request(app)
    .post("/api/v1/auth/change-password")
    .set(auth(first))
    .send({ oldPassword: INIT_PASSWORD, newPassword: ACTIVE_PASSWORD });
  expect(changed.status).toBe(200);
  return login(employeeNo, ACTIVE_PASSWORD);
}

async function logsFor(employeeId: string) {
  const res = await pool.query<{
    action: string;
    target_type: string;
    target_label: string;
    store_id: string | null;
    after: Record<string, unknown> | null;
  }>(
    `SELECT action, target_type, target_label, store_id, after
       FROM operation_logs
      WHERE target_id = $1 AND action = 'EMPLOYEE_CHANGE'
      ORDER BY created_at ASC, id ASC`,
    [employeeId],
  );
  return res.rows;
}

/* 跨用例共享的账号与档案 */
let staffA: { id: string; no: string; token: string; phone: string };
let staffB: { id: string; no: string; token: string; phone: string };
let financeFullToken = "";
let financeScopedToken = "";
let managerToken = "";

beforeAll(async () => {
  await pool.query(
    "TRUNCATE TABLE operation_logs, order_items, orders, store_goods, goods_scope, goods, categories, stores, org_closure, org_units, refresh_tokens, employees RESTART IDENTITY CASCADE",
  );
  await pool.query("ALTER SEQUENCE employee_no_seq RESTART WITH 10000000001");
  const hq = await seedHq();
  const unitA = await pool.query<{ id: string }>(
    `INSERT INTO org_units (code, name, type, parent_id, status)
     VALUES ('PRIV_STORE_A', '隐私测试A店', 'STORE', $1, 'ACTIVE') RETURNING id`,
    [hq.id],
  );
  const unitB = await pool.query<{ id: string }>(
    `INSERT INTO org_units (code, name, type, parent_id, status)
     VALUES ('PRIV_STORE_B', '隐私测试B店', 'STORE', $1, 'ACTIVE') RETURNING id`,
    [hq.id],
  );
  const storeA = await pool.query<{ id: string }>(
    `INSERT INTO stores (org_unit_id, name, status) VALUES ($1, '隐私测试A店', 'ACTIVE') RETURNING id`,
    [unitA.rows[0]!.id],
  );
  const storeB = await pool.query<{ id: string }>(
    `INSERT INTO stores (org_unit_id, name, status) VALUES ($1, '隐私测试B店', 'ACTIVE') RETURNING id`,
    [unitB.rows[0]!.id],
  );
  storeAId = storeA.rows[0]!.id;
  storeBId = storeB.rows[0]!.id;

  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [
    seeded.employeeNo,
  ]);
  superToken = await login(seeded.employeeNo, SUPER_PASSWORD);

  // A 店收银员：带全套隐私字段
  const phoneA = "13911110001";
  const a = await createEmployee({
    name: "隐私员工甲",
    roles: [ROLE_CODES.STAFF],
    storeId: storeAId,
    phone: phoneA,
    wechat: "wx_priv_alpha",
    email: "alpha@example.com",
    idCardNo: ID_CARD_A,
    address: "武汉市武昌区中南路 1 号",
    emergencyContactName: "甲家属",
    emergencyContactPhone: "13911119991",
    bankCardNo: BANK_CARD_A,
    bankName: "中国工商银行武汉分行",
    remark: "内部备注：仅超管可见",
    monthlySalary: 8000,
  });
  staffA = {
    id: a.id as string,
    no: a.employeeNo as string,
    phone: phoneA,
    token: await activate(a.employeeNo as string),
  };

  // B 店收银员
  const phoneB = "13911110002";
  const b = await createEmployee({
    name: "隐私员工乙",
    roles: [ROLE_CODES.STAFF],
    storeId: storeBId,
    phone: phoneB,
    idCardNo: ID_CARD_B,
    bankCardNo: "6217000010011234567",
    bankName: "中国建设银行",
    monthlySalary: 7000,
  });
  staffB = {
    id: b.id as string,
    no: b.employeeNo as string,
    phone: phoneB,
    token: await activate(b.employeeNo as string),
  };

  // 全店财务（白名单为空）
  const financeFull = await createEmployee({ name: "全店财务", roles: [ROLE_CODES.FINANCE] });
  financeFullToken = await activate(financeFull.employeeNo as string);

  // 白名单财务（仅 A 店）
  const financeScoped = await createEmployee({
    name: "A店财务",
    roles: [ROLE_CODES.FINANCE],
    scopeStoreIds: [storeAId],
  });
  financeScopedToken = await activate(financeScoped.employeeNo as string);

  // 店长（对照：无 payroll:read）
  const manager = await createEmployee({
    name: "隐私测试店长",
    roles: [ROLE_CODES.MANAGER],
    storeId: storeAId,
  });
  managerToken = await activate(manager.employeeNo as string);
});

describe("新字段读写与校验", () => {
  it("超管建档带全部新字段：返回明文，详情一致", async () => {
    const profile = await createEmployee({
      name: "校验员工",
      roles: [ROLE_CODES.STAFF],
      storeId: storeAId,
      wechat: "wx_check_01",
      email: "check01@example.com",
      idCardNo: ID_CARD_A,
      address: "广州市天河区体育西路 8 号",
      emergencyContactName: "李四",
      emergencyContactPhone: "13822223333",
      bankCardNo: BANK_CARD_A,
    });
    expect(profile).toMatchObject({
      wechat: "wx_check_01",
      email: "check01@example.com",
      idCardNo: ID_CARD_A,
      address: "广州市天河区体育西路 8 号",
      emergencyContactName: "李四",
      emergencyContactPhone: "13822223333",
      bankCardNo: BANK_CARD_A,
    });

    const detail = await request(app)
      .get(`/api/v1/employees/${profile.id as string}`)
      .set(auth(superToken));
    expect(detail.status).toBe(200);
    expect(detail.body.data).toMatchObject({
      wechat: "wx_check_01",
      idCardNo: ID_CARD_A,
      emergencyContactName: "李四",
    });
  });

  it("校验非法值：身份证校验位错 / 邮箱格式错 / 微信号非法 / 紧急联系人只填一半 → 400", async () => {
    const base = {
      name: "非法值员工",
      phone: nextPhone(),
      roles: [ROLE_CODES.STAFF],
      storeId: storeAId,
      hireDate: "2026-01-01",
      monthlySalary: 8000,
      initialPassword: INIT_PASSWORD,
    };
    const badIdCard = await request(app)
      .post("/api/v1/employees")
      .set(auth(superToken))
      .send({ ...base, idCardNo: `${ID_CARD_A.slice(0, 17)}0` });
    expect(badIdCard.status).toBe(400);

    const badEmail = await request(app)
      .post("/api/v1/employees")
      .set(auth(superToken))
      .send({ ...base, email: "not-an-email" });
    expect(badEmail.status).toBe(400);

    const badWechat = await request(app)
      .post("/api/v1/employees")
      .set(auth(superToken))
      .send({ ...base, wechat: "1" });
    expect(badWechat.status).toBe(400);

    const halfContact = await request(app)
      .post("/api/v1/employees")
      .set(auth(superToken))
      .send({ ...base, emergencyContactName: "只填了姓名" });
    expect(halfContact.status).toBe(400);
  });

  it("PATCH 更新新字段：明文返回；紧急联系人最终态只留一半 → 400；置 null 可清空", async () => {
    const profile = await createEmployee({
      name: "更新字段员工",
      roles: [ROLE_CODES.STAFF],
      storeId: storeAId,
      wechat: "wx_update_01",
      emergencyContactName: "王五",
      emergencyContactPhone: "13833334444",
    });
    const id = profile.id as string;

    const updated = await request(app)
      .patch(`/api/v1/employees/${id}`)
      .set(auth(superToken))
      .send({ wechat: "wx_update_02", address: "长沙市岳麓区麓山南路 2 号" });
    expect(updated.status, JSON.stringify(updated.body)).toBe(200);
    expect(updated.body.data).toMatchObject({
      wechat: "wx_update_02",
      address: "长沙市岳麓区麓山南路 2 号",
      emergencyContactName: "王五",
    });

    const half = await request(app)
      .patch(`/api/v1/employees/${id}`)
      .set(auth(superToken))
      .send({ emergencyContactPhone: null });
    expect(half.status).toBe(400);

    const cleared = await request(app)
      .patch(`/api/v1/employees/${id}`)
      .set(auth(superToken))
      .send({ wechat: null, address: null });
    expect(cleared.status).toBe(200);
    expect(cleared.body.data).toMatchObject({ wechat: null, address: null });
  });
});

describe("存储加密：身份证号与银行卡号落库为 v1: 密文", () => {
  it("库里 bank_card_no / id_card_no 均为 v1: 密文且不含明文；接口返回明文", async () => {
    const res = await pool.query<{ bank_card_no: string; id_card_no: string }>(
      "SELECT bank_card_no, id_card_no FROM employees WHERE id = $1",
      [staffA.id],
    );
    const row = res.rows[0]!;
    expect(row.bank_card_no.startsWith("v1:")).toBe(true);
    expect(row.bank_card_no).not.toContain(BANK_CARD_A);
    expect(row.id_card_no.startsWith("v1:")).toBe(true);
    expect(row.id_card_no).not.toContain(ID_CARD_A);

    const detail = await request(app).get(`/api/v1/employees/${staffA.id}`).set(auth(superToken));
    expect(detail.body.data.bankCardNo).toBe(BANK_CARD_A);
    expect(detail.body.data.idCardNo).toBe(ID_CARD_A);
  });

  it("修改银行卡号后库里仍是新密文，接口返回新明文", async () => {
    const created = await createEmployee({
      name: "换卡员工",
      roles: [ROLE_CODES.STAFF],
      storeId: storeAId,
      bankCardNo: "6222020200112233001",
    });
    const id = created.id as string;
    const nextCard = "6214830100112233445";
    const patched = await request(app)
      .patch(`/api/v1/employees/${id}`)
      .set(auth(superToken))
      .send({ bankCardNo: nextCard });
    expect(patched.status).toBe(200);
    expect(patched.body.data.bankCardNo).toBe(nextCard);

    const res = await pool.query<{ bank_card_no: string }>(
      "SELECT bank_card_no FROM employees WHERE id = $1",
      [id],
    );
    expect(res.rows[0]!.bank_card_no.startsWith("v1:")).toBe(true);
    expect(res.rows[0]!.bank_card_no).not.toContain(nextCard);
  });
});

describe("超管列表脱敏 / 详情明文", () => {
  it("GET /employees 只回脱敏摘要：含 *Masked，不含任何明文隐私键与值", async () => {
    const res = await request(app).get("/api/v1/employees?pageSize=100").set(auth(superToken));
    expect(res.status).toBe(200);
    const list = res.body.data.list as Array<Record<string, unknown>>;
    const item = list.find((x) => x.id === staffA.id);
    expect(item, "列表中应包含员工甲").toBeTruthy();

    expect(item!.phoneMasked).toBe("139****0001");
    expect(item!.wechatMasked).toBe(`w${"*".repeat(10)}ha`);
    expect(item!.bankCardMasked).toBe("6222***********3445");
    expect(item!.idCardMasked).toBe(`${ID_CARD_A.slice(0, 3)}***********${ID_CARD_A.slice(-4)}`);

    // 列表项不得出现明文隐私键（键存在即泄露）
    for (const key of [
      "phone",
      "wechat",
      "email",
      "idCardNo",
      "address",
      "emergencyContactName",
      "emergencyContactPhone",
      "bankCardNo",
      "bankName",
      "remark",
    ]) {
      expect(item, `列表项不应包含键 ${key}`).not.toHaveProperty(key);
    }

    // 整个响应体不得出现任何明文隐私值
    const raw = JSON.stringify(res.body.data);
    for (const secret of [
      staffA.phone,
      "wx_priv_alpha",
      "alpha@example.com",
      ID_CARD_A,
      "武汉市武昌区中南路 1 号",
      "甲家属",
      "13911119991",
      BANK_CARD_A,
      "中国工商银行武汉分行",
      staffB.phone,
      ID_CARD_B,
    ]) {
      expect(raw).not.toContain(secret);
    }
  });

  it("未录可选字段的员工：*Masked 摘要为 null，列表照常返回", async () => {
    const created = await createEmployee({
      name: "无隐私字段员工",
      roles: [ROLE_CODES.STAFF],
      storeId: storeAId,
    });
    const res = await request(app).get("/api/v1/employees?pageSize=100").set(auth(superToken));
    const item = (res.body.data.list as Array<Record<string, unknown>>).find(
      (x) => x.id === created.id,
    );
    expect(item).toBeTruthy();
    expect(item!.wechatMasked).toBeNull();
    expect(item!.bankCardMasked).toBeNull();
    expect(item!.idCardMasked).toBeNull();
  });

  it("非超管（员工 / 店长 / 财务）访问列表、详情、改档案一律 403", async () => {
    for (const token of [staffA.token, managerToken, financeFullToken]) {
      expect((await request(app).get("/api/v1/employees").set(auth(token))).status).toBe(403);
      expect(
        (await request(app).get(`/api/v1/employees/${staffB.id}`).set(auth(token))).status,
      ).toBe(403);
      expect(
        (
          await request(app)
            .patch(`/api/v1/employees/${staffB.id}`)
            .set(auth(token))
            .send({ monthlySalary: 99999 })
        ).status,
      ).toBe(403);
    }
  });
});

describe("GET /employees/me：本人只看自己", () => {
  it("普通员工拿到自己的完整明文（含隐私字段），不含内部备注 / 权限例外 / 改密状态", async () => {
    const res = await request(app).get("/api/v1/employees/me").set(auth(staffA.token));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toMatchObject({
      id: staffA.id,
      employeeNo: staffA.no,
      name: "隐私员工甲",
      phone: staffA.phone,
      wechat: "wx_priv_alpha",
      email: "alpha@example.com",
      idCardNo: ID_CARD_A,
      address: "武汉市武昌区中南路 1 号",
      emergencyContactName: "甲家属",
      emergencyContactPhone: "13911119991",
      bankCardNo: BANK_CARD_A,
      bankName: "中国工商银行武汉分行",
      monthlySalary: 8000,
    });
    expect(res.body.data).not.toHaveProperty("remark");
    expect(res.body.data).not.toHaveProperty("permissionGrants");
    expect(res.body.data).not.toHaveProperty("permissionRevokes");
    expect(res.body.data).not.toHaveProperty("mustChangePassword");
  });

  it("零参数：带 ?id=他人 也只会返回本人；不同账号各看各的", async () => {
    const asA = await request(app)
      .get(`/api/v1/employees/me?id=${staffB.id}`)
      .set(auth(staffA.token));
    expect(asA.status).toBe(200);
    expect(asA.body.data.id).toBe(staffA.id);

    const asB = await request(app).get("/api/v1/employees/me").set(auth(staffB.token));
    expect(asB.status).toBe(200);
    expect(asB.body.data.id).toBe(staffB.id);
    expect(asB.body.data.phone).toBe(staffB.phone);
    expect(asB.body.data.bankCardNo).toBe("6217000010011234567");

    const asFinance = await request(app).get("/api/v1/employees/me").set(auth(financeFullToken));
    expect(asFinance.status).toBe(200);
    expect(asFinance.body.data.name).toBe("全店财务");
  });

  it("未登录 401；财务也无权看别人的 /me（只能看自己）", async () => {
    expect((await request(app).get("/api/v1/employees/me")).status).toBe(401);

    const financeMe = await request(app).get("/api/v1/employees/me").set(auth(financeFullToken));
    expect(financeMe.body.data.id).not.toBe(staffA.id);
    expect(financeMe.body.data.id).not.toBe(staffB.id);
  });
});

describe("GET /employees/payroll-roster：财务/超管只读发薪名册", () => {
  it("全店财务 200：跨店在职员工 + 总部未分配，含联系方式与银行卡明文", async () => {
    const res = await request(app)
      .get("/api/v1/employees/payroll-roster")
      .set(auth(financeFullToken));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const list = res.body.data as Array<Record<string, unknown>>;
    const a = list.find((x) => x.id === staffA.id);
    const b = list.find((x) => x.id === staffB.id);
    expect(a, "应含 A 店员工").toBeTruthy();
    expect(b, "应含 B 店员工").toBeTruthy();
    expect(a).toMatchObject({
      phone: staffA.phone,
      wechat: "wx_priv_alpha",
      email: "alpha@example.com",
      idCardNo: ID_CARD_A,
      address: "武汉市武昌区中南路 1 号",
      emergencyContactName: "甲家属",
      emergencyContactPhone: "13911119991",
      bankCardNo: BANK_CARD_A,
      bankName: "中国工商银行武汉分行",
      storeId: storeAId,
      storeName: "隐私测试A店",
      monthlySalary: 8000,
    });
    // 跨店时带上总部未分配（名册口径与 /finance/payroll 一致）
    expect(list.some((x) => x.storeName === "总部 / 未分配")).toBe(true);
    // 财务只读视图不暴露管理字段
    expect(a).not.toHaveProperty("remark");
    expect(a).not.toHaveProperty("permissionGrants");
    expect(a).not.toHaveProperty("mustChangePassword");
  });

  it("超管也持有 payroll:read：可读发薪名册", async () => {
    const res = await request(app).get("/api/v1/employees/payroll-roster").set(auth(superToken));
    expect(res.status).toBe(200);
    expect((res.body.data as Array<Record<string, unknown>>).some((x) => x.id === staffA.id)).toBe(
      true,
    );
  });

  it("白名单财务（仅 A 店）：只看 A 店 + 未分配；查 B 店 403；指定 A 店不含未分配", async () => {
    const res = await request(app)
      .get("/api/v1/employees/payroll-roster")
      .set(auth(financeScopedToken));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const list = res.body.data as Array<Record<string, unknown>>;
    expect(list.some((x) => x.id === staffA.id)).toBe(true);
    expect(list.some((x) => x.id === staffB.id)).toBe(false);
    // 白名单外门店（含 B 店）一律不出现
    expect(list.every((x) => x.storeId === storeAId || x.storeId === null)).toBe(true);

    const outOfScope = await request(app)
      .get(`/api/v1/employees/payroll-roster?storeId=${storeBId}`)
      .set(auth(financeScopedToken));
    expect(outOfScope.status).toBe(403);

    const inScope = await request(app)
      .get(`/api/v1/employees/payroll-roster?storeId=${storeAId}`)
      .set(auth(financeScopedToken));
    expect(inScope.status).toBe(200);
    const single = inScope.body.data as Array<Record<string, unknown>>;
    expect(single.length).toBeGreaterThan(0);
    expect(single.every((x) => x.storeId === storeAId)).toBe(true);
  });

  it("其他角色（员工 / 店长）403；未登录 401", async () => {
    expect(
      (await request(app).get("/api/v1/employees/payroll-roster").set(auth(staffA.token))).status,
    ).toBe(403);
    expect(
      (await request(app).get("/api/v1/employees/payroll-roster").set(auth(managerToken))).status,
    ).toBe(403);
    expect((await request(app).get("/api/v1/employees/payroll-roster")).status).toBe(401);
  });

  it("关键字过滤（姓名 / 手机号 / 工号）与停用员工剔除", async () => {
    const created = await createEmployee({
      name: "关键字员工丙",
      roles: [ROLE_CODES.STAFF],
      storeId: storeAId,
      phone: "13977770003",
    });
    const id = created.id as string;

    const byName = await request(app)
      .get(`/api/v1/employees/payroll-roster?keyword=${encodeURIComponent("关键字员工丙")}`)
      .set(auth(financeFullToken));
    expect(byName.status).toBe(200);
    expect((byName.body.data as Array<{ id: string }>).map((x) => x.id)).toEqual([id]);

    const byPhone = await request(app)
      .get("/api/v1/employees/payroll-roster?keyword=13977770003")
      .set(auth(financeFullToken));
    expect((byPhone.body.data as Array<{ id: string }>).map((x) => x.id)).toEqual([id]);

    const byNo = await request(app)
      .get(`/api/v1/employees/payroll-roster?keyword=${created.employeeNo as string}`)
      .set(auth(financeFullToken));
    expect((byNo.body.data as Array<{ id: string }>).map((x) => x.id)).toEqual([id]);

    // 停用后不在发薪名册（在职口径）
    const disabled = await request(app)
      .post(`/api/v1/employees/${id}/disable`)
      .set(auth(superToken));
    expect(disabled.status).toBe(200);
    const after = await request(app)
      .get(`/api/v1/employees/payroll-roster?keyword=${encodeURIComponent("关键字员工丙")}`)
      .set(auth(financeFullToken));
    expect(after.body.data).toEqual([]);
  });

  it("财务只读：不能改档案、不能配权限、不能看员工列表", async () => {
    const patch = await request(app)
      .patch(`/api/v1/employees/${staffA.id}`)
      .set(auth(financeFullToken))
      .send({ monthlySalary: 99999 });
    expect(patch.status).toBe(403);
    const perms = await request(app)
      .put(`/api/v1/employees/${staffA.id}/permissions`)
      .set(auth(financeFullToken))
      .send({ grants: [], revokes: [] });
    expect(perms.status).toBe(403);
    const list = await request(app).get("/api/v1/employees").set(auth(financeFullToken));
    expect(list.status).toBe(403);
  });

  it("现有 /finance/payroll 薪资核算报表口径不变：仍不返回银行卡/联系方式", async () => {
    const res = await request(app).get("/api/v1/finance/payroll").set(auth(financeFullToken));
    expect(res.status).toBe(200);
    const raw = JSON.stringify(res.body.data);
    expect(raw).not.toContain(BANK_CARD_A);
    expect(raw).not.toContain(ID_CARD_A);
    expect(raw).not.toContain(staffA.phone);
    expect(raw).not.toContain("wx_priv_alpha");
  });
});

describe("审计：员工档案变更写 EMPLOYEE_CHANGE，且不抄明文隐私值", () => {
  it("CREATE 日志：change=CREATE，含工号与角色，不含手机号明文", async () => {
    const profile = await createEmployee({
      name: "审计员工丁",
      roles: [ROLE_CODES.STAFF],
      storeId: storeAId,
      phone: "13966660004",
      wechat: "wx_audit_04",
      bankCardNo: "6222020200112233004",
      bankName: "招商银行",
    });
    const logs = await logsFor(profile.id as string);
    expect(logs.length).toBe(1);
    const log = logs[0]!;
    expect(log.target_type).toBe("EMPLOYEE");
    expect(log.target_label).toBe("审计员工丁");
    expect(log.store_id).toBe(storeAId);
    expect(log.after).toMatchObject({
      change: "CREATE",
      employeeNo: profile.employeeNo,
      roles: [ROLE_CODES.STAFF],
    });
    const raw = JSON.stringify(log.after);
    expect(raw).not.toContain("13966660004");
    expect(raw).not.toContain("wx_audit_04");
    expect(raw).not.toContain("6222020200112233004");
    expect(raw).not.toContain("招商银行");
  });

  it("UPDATE 日志：只记改动字段名；改银行卡/微信后日志里没有新明文值", async () => {
    const profile = await createEmployee({
      name: "审计员工戊",
      roles: [ROLE_CODES.STAFF],
      storeId: storeAId,
      bankCardNo: "6222020200112233005",
      wechat: "wx_audit_05",
    });
    const id = profile.id as string;
    const newCard = "6217000010011239999";
    const patched = await request(app)
      .patch(`/api/v1/employees/${id}`)
      .set(auth(superToken))
      .send({ bankCardNo: newCard, wechat: "wx_audit_05_new", name: "审计员工戊改" });
    expect(patched.status).toBe(200);

    const logs = await logsFor(id);
    const updateLog = logs.find((l) => l.after?.change === "UPDATE");
    expect(updateLog, "应有 UPDATE 日志").toBeTruthy();
    const fields = updateLog!.after!.fields as string[];
    expect(fields).toEqual(expect.arrayContaining(["bankCardNo", "wechat", "name"]));
    expect(fields).not.toContain("phone");
    const raw = JSON.stringify(updateLog!.after);
    expect(raw).not.toContain(newCard);
    expect(raw).not.toContain("wx_audit_05_new");
    expect(raw).not.toContain("6217000010011239999");
  });

  it("权限例外日志：change=PERMISSIONS，只记权限码；停用/启用/重置密码各有对应动作", async () => {
    const profile = await createEmployee({
      name: "审计员工己",
      roles: [ROLE_CODES.STAFF],
      storeId: storeAId,
    });
    const id = profile.id as string;

    const put = await request(app)
      .put(`/api/v1/employees/${id}/permissions`)
      .set(auth(superToken))
      .send({ grants: [PERMISSIONS.REPORT_SALES_READ], revokes: [] });
    expect(put.status, JSON.stringify(put.body)).toBe(200);

    await request(app).post(`/api/v1/employees/${id}/disable`).set(auth(superToken));
    await request(app).post(`/api/v1/employees/${id}/enable`).set(auth(superToken));
    await request(app)
      .post(`/api/v1/employees/${id}/reset-password`)
      .set(auth(superToken))
      .send({ newPassword: "Reset@123456" });

    const logs = await logsFor(id);
    const changes = logs.map((l) => l.after?.change);
    expect(changes).toEqual(
      expect.arrayContaining(["CREATE", "PERMISSIONS", "DISABLE", "ENABLE", "RESET_PASSWORD"]),
    );
    const permLog = logs.find((l) => l.after?.change === "PERMISSIONS");
    expect(permLog!.after).toMatchObject({ grants: [PERMISSIONS.REPORT_SALES_READ] });
  });
});
