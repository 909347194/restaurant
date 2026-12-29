/**
 * 集成测试：门店员工分组（排班页「快捷名单」）。
 * 覆盖：
 * - 权限沿用 schedule:manage：店长 / 厨师长 / 副厨师长可读写且共享一份；经理 / 员工 / 财务 / 超管 403；未登录 401；
 * - 跨店 403；成员只能是本店在职员工（外店员工 / 不存在员工 403）；
 * - 整店整体替换语义（顺序、改名互换、清空）、幂等（内容不变不写库不记日志）；
 * - 读取过滤离职员工，且再次保存后离职成员行被清掉；
 * - 入库校验（空名 / 超长 / 重名 / 组内重复 / 超量）400；
 * - 操作日志 EMPLOYEE_GROUP_CHANGE 前后快照。
 * 跑在真实 PostgreSQL 测试库（restaurant_test）上。
 */
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ROLE_CODES } from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
let superToken = "";
let hqId = "";
let storeAId = "";
let storeBId = "";
let storeManagerAToken = "";
let headChefAToken = "";
let deputyChefAToken = "";
let managerAToken = "";
let staffA1Id = "";
let staffA2Id = "";
let staffAToken = "";
let staffBId = "";
let storeManagerBToken = "";
let financeToken = "";

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

async function login(employeeNo: string, password: string): Promise<string> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200)
    throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data.accessToken as string;
}

async function activeEmployee(
  name: string,
  role: string,
  storeId: string | null,
): Promise<{ token: string; id: string }> {
  const phone = `137${String(Date.now()).slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;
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
  const id = created.body.data.id as string;
  const employeeNo = created.body.data.employeeNo as string;
  const first = await login(employeeNo, "Init@123456");
  const changed = await request(app)
    .post("/api/v1/auth/change-password")
    .set(auth(first))
    .send({ oldPassword: "Init@123456", newPassword: "Active@123456" });
  expect(changed.status).toBe(200);
  return { token: await login(employeeNo, "Active@123456"), id };
}

async function newStore(code: string, name: string): Promise<string> {
  const unit = await request(app)
    .post("/api/v1/store/org-units")
    .set(auth(superToken))
    .send({ code, name, type: "STORE", parentId: hqId });
  expect(unit.status).toBe(201);
  const store = await request(app)
    .post("/api/v1/store/stores")
    .set(auth(superToken))
    .send({ orgUnitId: unit.body.data.id });
  expect(store.status).toBe(201);
  return store.body.data.id as string;
}

function listGroups(storeId: string, token: string) {
  return request(app).get(`/api/v1/employee-groups?storeId=${storeId}`).set(auth(token));
}

function saveGroups(
  storeId: string,
  groups: Array<{ name: string; employeeIds: string[] }>,
  token: string,
) {
  return request(app).put("/api/v1/employee-groups").set(auth(token)).send({ storeId, groups });
}

async function countLogs(storeId: string): Promise<number> {
  const rows = await pool.query(
    "SELECT 1 FROM operation_logs WHERE action = 'EMPLOYEE_GROUP_CHANGE' AND store_id = $1",
    [storeId],
  );
  return rows.rows.length;
}

beforeAll(async () => {
  await pool.query(
    `TRUNCATE TABLE employee_group_members, employee_groups, employee_schedules, operation_logs,
       refresh_tokens, employees, stores, org_closure, org_units RESTART IDENTITY CASCADE`,
  );
  const hq = await seedHq();
  hqId = hq.id;
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [
    seeded.employeeNo,
  ]);
  superToken = await login(seeded.employeeNo, SUPER_PASSWORD);

  storeAId = await newStore("GRP_A", "名单测试A店");
  storeBId = await newStore("GRP_B", "名单测试B店");

  storeManagerAToken = (await activeEmployee("名单店长A", ROLE_CODES.STORE_MANAGER, storeAId))
    .token;
  headChefAToken = (await activeEmployee("名单厨师长A", ROLE_CODES.HEAD_CHEF, storeAId)).token;
  deputyChefAToken = (await activeEmployee("名单副厨师长A", ROLE_CODES.DEPUTY_HEAD_CHEF, storeAId))
    .token;
  managerAToken = (await activeEmployee("名单经理A", ROLE_CODES.MANAGER, storeAId)).token;
  const staffA1 = await activeEmployee("名单员工A1", ROLE_CODES.STAFF, storeAId);
  staffA1Id = staffA1.id;
  staffAToken = staffA1.token;
  staffA2Id = (await activeEmployee("名单员工A2", ROLE_CODES.STAFF, storeAId)).id;
  staffBId = (await activeEmployee("名单员工B", ROLE_CODES.STAFF, storeBId)).id;
  storeManagerBToken = (await activeEmployee("名单店长B", ROLE_CODES.STORE_MANAGER, storeBId))
    .token;
  financeToken = (await activeEmployee("名单财务", ROLE_CODES.FINANCE, null)).token;
});

afterAll(async () => {
  await pool.end();
});

describe("快捷名单：读写与共享", () => {
  it("初始为空；店长保存两组后按提交顺序读回（名称去空白、成员顺序保持）", async () => {
    const empty = await listGroups(storeAId, storeManagerAToken);
    expect(empty.status).toBe(200);
    expect(empty.body.data).toEqual({ storeId: storeAId, groups: [] });

    const saved = await saveGroups(
      storeAId,
      [
        { name: " 后厨 ", employeeIds: [staffA2Id, staffA1Id] },
        { name: "前厅", employeeIds: [staffA1Id] },
      ],
      storeManagerAToken,
    );
    expect(saved.status).toBe(200);
    const groups = saved.body.data.groups as Array<{
      id: string;
      name: string;
      employeeIds: string[];
    }>;
    expect(groups.map((g) => g.name)).toEqual(["后厨", "前厅"]);
    expect(groups[0]!.employeeIds).toEqual([staffA2Id, staffA1Id]);
    expect(groups[1]!.employeeIds).toEqual([staffA1Id]);
    expect(groups[0]!.id).not.toBe(groups[1]!.id);

    const fetched = await listGroups(storeAId, storeManagerAToken);
    expect(fetched.status).toBe(200);
    expect(fetched.body.data.groups).toEqual(groups);
  });

  it("店长 / 厨师长 / 副厨师长共享同一份名单（厨师长写、店长读得到）", async () => {
    const byChef = await saveGroups(
      storeAId,
      [{ name: "后厨", employeeIds: [staffA2Id] }],
      headChefAToken,
    );
    expect(byChef.status).toBe(200);

    const readByManager = await listGroups(storeAId, storeManagerAToken);
    expect(readByManager.status).toBe(200);
    expect(
      (readByManager.body.data.groups as Array<{ name: string; employeeIds: string[] }>).map(
        (g) => ({ name: g.name, employeeIds: g.employeeIds }),
      ),
    ).toEqual([{ name: "后厨", employeeIds: [staffA2Id] }]);

    const byDeputy = await saveGroups(
      storeAId,
      [
        { name: "后厨", employeeIds: [staffA2Id] },
        { name: "前厅", employeeIds: [staffA1Id] },
      ],
      deputyChefAToken,
    );
    expect(byDeputy.status).toBe(200);
    expect((byDeputy.body.data.groups as Array<{ name: string }>).map((g) => g.name)).toEqual([
      "后厨",
      "前厅",
    ]);
  });
});

describe("快捷名单：权限与范围", () => {
  it("经理 / 普通员工 / 财务 / 超管读写均 403；未登录 401", async () => {
    for (const token of [managerAToken, staffAToken, financeToken, superToken]) {
      const read = await listGroups(storeAId, token);
      expect(read.status).toBe(403);
      const write = await saveGroups(storeAId, [{ name: "后厨", employeeIds: [] }], token);
      expect(write.status).toBe(403);
    }
    const anonymousRead = await request(app).get(`/api/v1/employee-groups?storeId=${storeAId}`);
    expect(anonymousRead.status).toBe(401);
    const anonymousWrite = await request(app)
      .put("/api/v1/employee-groups")
      .send({ storeId: storeAId, groups: [] });
    expect(anonymousWrite.status).toBe(401);
  });

  it("跨店 403（B店店长读/写A店）；成员只能放本店在职员工（外店 / 不存在 403）", async () => {
    const crossRead = await listGroups(storeAId, storeManagerBToken);
    expect(crossRead.status).toBe(403);
    const crossWrite = await saveGroups(storeAId, [], storeManagerBToken);
    expect(crossWrite.status).toBe(403);

    const otherStoreStaff = await saveGroups(
      storeAId,
      [{ name: "后厨", employeeIds: [staffBId] }],
      storeManagerAToken,
    );
    expect(otherStoreStaff.status).toBe(403);

    const ghost = await saveGroups(
      storeAId,
      [{ name: "后厨", employeeIds: ["00000000-0000-4000-8000-000000000000"] }],
      storeManagerAToken,
    );
    expect(ghost.status).toBe(403);
  });
});

describe("快捷名单：校验与整体替换", () => {
  it("空名 / 超长名 / 重名 / 组内重复员工 / 超量均 400", async () => {
    expect(
      (await saveGroups(storeAId, [{ name: "   ", employeeIds: [] }], storeManagerAToken)).status,
    ).toBe(400);
    expect(
      (
        await saveGroups(
          storeAId,
          [{ name: "一二三四五六七八九十一二三四五六七八九十一", employeeIds: [] }],
          storeManagerAToken,
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await saveGroups(
          storeAId,
          [
            { name: "后厨", employeeIds: [] },
            { name: "后厨", employeeIds: [staffA1Id] },
          ],
          storeManagerAToken,
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await saveGroups(
          storeAId,
          [{ name: "后厨", employeeIds: [staffA1Id, staffA1Id] }],
          storeManagerAToken,
        )
      ).status,
    ).toBe(400);

    const eleven = Array.from({ length: 11 }, (_, i) => ({
      name: `名单${i + 1}`,
      employeeIds: [],
    }));
    expect((await saveGroups(storeAId, eleven, storeManagerAToken)).status).toBe(400);

    const tooManyMembers = Array.from(
      { length: 51 },
      (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
    );
    expect(
      (
        await saveGroups(
          storeAId,
          [{ name: "后厨", employeeIds: tooManyMembers }],
          storeManagerAToken,
        )
      ).status,
    ).toBe(400);
  });

  it("整店整体替换：少传即删；传空数组清空；两个名单互换名字也能保存", async () => {
    const swapped = await saveGroups(
      storeAId,
      [
        { name: "前厅", employeeIds: [staffA2Id] },
        { name: "后厨", employeeIds: [staffA1Id] },
      ],
      storeManagerAToken,
    );
    expect(swapped.status).toBe(200);
    const swappedGroups = swapped.body.data.groups as Array<{
      name: string;
      employeeIds: string[];
    }>;
    expect(swappedGroups.map((g) => ({ name: g.name, employeeIds: g.employeeIds }))).toEqual([
      { name: "前厅", employeeIds: [staffA2Id] },
      { name: "后厨", employeeIds: [staffA1Id] },
    ]);

    const shrunk = await saveGroups(
      storeAId,
      [{ name: "全店骨干", employeeIds: [staffA1Id, staffA2Id] }],
      storeManagerAToken,
    );
    expect(shrunk.status).toBe(200);
    expect((shrunk.body.data.groups as Array<{ name: string }>).map((g) => g.name)).toEqual([
      "全店骨干",
    ]);
    const dbRows = await pool.query("SELECT 1 FROM employee_groups WHERE store_id = $1", [
      storeAId,
    ]);
    expect(dbRows.rows).toHaveLength(1);

    const cleared = await saveGroups(storeAId, [], storeManagerAToken);
    expect(cleared.status).toBe(200);
    expect(cleared.body.data.groups).toEqual([]);
    const memberRows = await pool.query(
      "SELECT 1 FROM employee_group_members m JOIN employee_groups g ON g.id = m.group_id WHERE g.store_id = $1",
      [storeAId],
    );
    expect(memberRows.rows).toHaveLength(0);
  });
});

describe("快捷名单：离职与操作日志", () => {
  it("读取过滤离职员工、成员行保留；再次保存后离职成员被清掉", async () => {
    const saved = await saveGroups(
      storeAId,
      [{ name: "后厨", employeeIds: [staffA1Id, staffA2Id] }],
      storeManagerAToken,
    );
    expect(saved.status).toBe(200);

    const disabled = await request(app)
      .post(`/api/v1/employees/${staffA2Id}/disable`)
      .set(auth(superToken));
    expect(disabled.status).toBe(200);

    const afterDisable = await listGroups(storeAId, storeManagerAToken);
    expect(afterDisable.status).toBe(200);
    expect(afterDisable.body.data.groups[0].employeeIds).toEqual([staffA1Id]);
    const kept = await pool.query("SELECT 1 FROM employee_group_members WHERE employee_id = $1", [
      staffA2Id,
    ]);
    expect(kept.rows).toHaveLength(1);

    // 重新启用：成员关系还在，名单里恢复显示
    const enabled = await request(app)
      .post(`/api/v1/employees/${staffA2Id}/enable`)
      .set(auth(superToken));
    expect(enabled.status).toBe(200);
    const afterEnable = await listGroups(storeAId, storeManagerAToken);
    expect(afterEnable.body.data.groups[0].employeeIds).toEqual([staffA1Id, staffA2Id]);

    // 停用后保存一份只含在职成员的名单：离职成员行被整体替换清掉
    await request(app).post(`/api/v1/employees/${staffA2Id}/disable`).set(auth(superToken));
    const resaved = await saveGroups(
      storeAId,
      [
        { name: "后厨", employeeIds: [staffA1Id] },
        { name: "前厅", employeeIds: [staffA1Id] },
      ],
      storeManagerAToken,
    );
    expect(resaved.status).toBe(200);
    const gone = await pool.query("SELECT 1 FROM employee_group_members WHERE employee_id = $1", [
      staffA2Id,
    ]);
    expect(gone.rows).toHaveLength(0);
  });

  it("保存登记操作日志 EMPLOYEE_GROUP_CHANGE（含前后快照）；内容未变再保存不写库不记日志", async () => {
    await pool.query("DELETE FROM operation_logs WHERE action = 'EMPLOYEE_GROUP_CHANGE'");
    const first = await saveGroups(
      storeAId,
      [{ name: "后厨", employeeIds: [staffA1Id] }],
      storeManagerAToken,
    );
    expect(first.status).toBe(200);
    expect(await countLogs(storeAId)).toBe(1);

    const logs = await pool.query(
      "SELECT target_type, target_label, before, after, operator_name FROM operation_logs WHERE action = 'EMPLOYEE_GROUP_CHANGE' AND store_id = $1",
      [storeAId],
    );
    expect(logs.rows[0].target_type).toBe("EMPLOYEE_GROUP");
    expect(logs.rows[0].target_label).toContain("排班快捷名单");
    expect(logs.rows[0].operator_name).toBe("名单店长A");
    expect(logs.rows[0].after).toEqual({
      groups: [{ name: "后厨", employeeIds: [staffA1Id] }],
    });
    expect(logs.rows[0].before.groups).not.toEqual(logs.rows[0].after.groups);

    // 同一份内容再存一次：幂等，不新增日志
    const again = await saveGroups(
      storeAId,
      [{ name: "后厨", employeeIds: [staffA1Id] }],
      storeManagerAToken,
    );
    expect(again.status).toBe(200);
    expect(await countLogs(storeAId)).toBe(1);

    // 非法保存（组内员工重复）不写库不记日志
    const invalid = await saveGroups(
      storeAId,
      [{ name: "后厨", employeeIds: [staffA1Id, staffA1Id] }],
      storeManagerAToken,
    );
    expect(invalid.status).toBe(400);
    expect(await countLogs(storeAId)).toBe(1);

    const renamed = await saveGroups(
      storeAId,
      [{ name: "后厨组", employeeIds: [staffA1Id] }],
      storeManagerAToken,
    );
    expect(renamed.status).toBe(200);
    const latest = await pool.query(
      "SELECT before, after FROM operation_logs WHERE action = 'EMPLOYEE_GROUP_CHANGE' AND store_id = $1 ORDER BY created_at DESC LIMIT 1",
      [storeAId],
    );
    expect(latest.rows[0].before).toEqual({
      groups: [{ name: "后厨", employeeIds: [staffA1Id] }],
    });
    expect(latest.rows[0].after).toEqual({
      groups: [{ name: "后厨组", employeeIds: [staffA1Id] }],
    });
  });
});
