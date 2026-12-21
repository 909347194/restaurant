/**
 * 集成测试：公告（Web 后台发布 → 员工 App 只读）。
 * 覆盖：仅超管可发（店长/厨师长/员工 403）；生效时间窗（未开始/生效中/已过期只在 active 里区分）；
 *       门店范围（全部门店 vs 指定门店）；已读回执幂等；撤回后立即消失；非法时间窗 400；未登录 401。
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
let staffAToken = "";
let staffBToken = "";
let managerAToken = "";

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

async function login(employeeNo: string, password: string): Promise<string> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200)
    throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data.accessToken as string;
}

async function activeEmployee(name: string, role: string, storeId: string): Promise<string> {
  const phone = `138${String(Date.now()).slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;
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
  expect(created.status).toBe(201);
  const employeeNo = created.body.data.employeeNo as string;
  const first = await login(employeeNo, "Init@123456");
  const changed = await request(app)
    .post("/api/v1/auth/change-password")
    .set(auth(first))
    .send({ oldPassword: "Init@123456", newPassword: "Active@123456" });
  expect(changed.status).toBe(200);
  return login(employeeNo, "Active@123456");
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

function iso(offsetMs: number): string {
  return new Date(Date.now() + offsetMs).toISOString();
}

beforeAll(async () => {
  await pool.query(
    `TRUNCATE TABLE announcement_reads, announcements, operation_logs, refresh_tokens, employees,
       stores, org_closure, org_units RESTART IDENTITY CASCADE`,
  );
  const hq = await seedHq();
  hqId = hq.id;
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [
    seeded.employeeNo,
  ]);
  superToken = await login(seeded.employeeNo, SUPER_PASSWORD);

  storeAId = await newStore("ANN_A", "公告测试A店");
  storeBId = await newStore("ANN_B", "公告测试B店");
  staffAToken = await activeEmployee("公告员工A", ROLE_CODES.STAFF, storeAId);
  staffBToken = await activeEmployee("公告员工B", ROLE_CODES.STAFF, storeBId);
  managerAToken = await activeEmployee("公告店长A", ROLE_CODES.STORE_MANAGER, storeAId);
});

afterAll(async () => {
  await pool.end();
});

describe("公告：发布权限", () => {
  it("未登录 401", async () => {
    const res = await request(app).get("/api/v1/announcements/active");
    expect(res.status).toBe(401);
  });

  it("店长 / 普通员工不能发布（403），即使带完整合法入参", async () => {
    const body = { title: "店长想发", body: "内容", startAt: iso(-60_000), endAt: iso(3_600_000) };
    for (const token of [managerAToken, staffAToken]) {
      const res = await request(app).post("/api/v1/announcements").set(auth(token)).send(body);
      expect(res.status).toBe(403);
    }
  });

  it("被账号例外委派 announcement:publish 的店长：只能发本店，跨店 / 全店公告 403", async () => {
    // 发布权限可被「账号级权限例外」委派给非超管，此时必须靠数据范围收口，
    // 否则店长能把自己的公告推到别家门店、甚至发全公司（范围外门店只能由总部发）。
    await pool.query(
      `update employees set permission_grants = array['announcement:publish']
        where store_id = $1 and name = $2`,
      [storeAId, "公告店长A"],
    );
    const post = (storeId: string | null) =>
      request(app)
        .post("/api/v1/announcements")
        .set(auth(managerAToken))
        .send({
          title: "委派店长发布",
          body: "内容",
          storeId,
          startAt: iso(-60_000),
          endAt: iso(3_600_000),
        });
    try {
      // 权限已被委派：本店发布成功
      const own = await post(storeAId);
      expect(own.status).toBe(201);
      // 范围外门店：403（不得越店）
      const other = await post(storeBId);
      expect(other.status).toBe(403);
      // 全部门店公告：403（只有总部/超管可发）
      const all = await post(null);
      expect(all.status).toBe(403);
      expect(all.body.message).toContain("总部");
    } finally {
      await pool.query("update employees set permission_grants = null where store_id = $1", [
        storeAId,
      ]);
      // 本用例发出去的公告会进 A 店 active，必须清掉，否则污染后续「时间窗」用例的标题断言
      await pool.query("delete from announcements where title = $1", ["委派店长发布"]);
    }
  });

  it("结束时间早于开始时间 400；超过最长持续天数 400", async () => {
    const reversed = await request(app)
      .post("/api/v1/announcements")
      .set(auth(superToken))
      .send({ title: "倒挂", body: "内容", startAt: iso(3_600_000), endAt: iso(-60_000) });
    expect(reversed.status).toBe(400);

    const tooLong = await request(app)
      .post("/api/v1/announcements")
      .set(auth(superToken))
      .send({ title: "太久", body: "内容", startAt: iso(0), endAt: iso(40 * 86_400_000) });
    expect(tooLong.status).toBe(400);
  });
});

describe("公告：生效时间窗与门店范围", () => {
  it("只有当前时间窗内的公告出现在 active；过期/未开始的只在列表里", async () => {
    const activeRes = await request(app)
      .post("/api/v1/announcements")
      .set(auth(superToken))
      .send({
        title: "今天下午例会",
        body: "15:00 前厅集合",
        startAt: iso(-60_000),
        endAt: iso(3_600_000),
      });
    expect(activeRes.status).toBe(201);

    const expiredRes = await request(app)
      .post("/api/v1/announcements")
      .set(auth(superToken))
      .send({
        title: "昨天停水",
        body: "已恢复",
        startAt: iso(-7_200_000),
        endAt: iso(-3_600_000),
      });
    expect(expiredRes.status).toBe(201);

    const scheduledRes = await request(app)
      .post("/api/v1/announcements")
      .set(auth(superToken))
      .send({
        title: "明早消防演练",
        body: "9:00",
        startAt: iso(3_600_000),
        endAt: iso(7_200_000),
      });
    expect(scheduledRes.status).toBe(201);

    const active = await request(app).get("/api/v1/announcements/active").set(auth(staffAToken));
    expect(active.status).toBe(200);
    const activeTitles = active.body.data.items.map((item: { title: string }) => item.title);
    expect(activeTitles).toEqual(["今天下午例会"]);

    const list = await request(app).get("/api/v1/announcements").set(auth(staffAToken));
    expect(list.status).toBe(200);
    const byTitle = new Map(
      list.body.data.items.map((item: { title: string; status: string }) => [
        item.title,
        item.status,
      ]),
    );
    expect(byTitle.get("今天下午例会")).toBe("ACTIVE");
    expect(byTitle.get("昨天停水")).toBe("EXPIRED");
    expect(byTitle.get("明早消防演练")).toBe("SCHEDULED");
  });

  it("指定门店的公告只对本店可见，别店看不到（active 与列表都不含）", async () => {
    const res = await request(app)
      .post("/api/v1/announcements")
      .set(auth(superToken))
      .send({
        title: "A店专属通知",
        body: "仅 A 店",
        storeId: storeAId,
        startAt: iso(-60_000),
        endAt: iso(3_600_000),
      });
    expect(res.status).toBe(201);

    const aActive = await request(app).get("/api/v1/announcements/active").set(auth(staffAToken));
    expect(aActive.body.data.items.some((i: { title: string }) => i.title === "A店专属通知")).toBe(
      true,
    );

    const bActive = await request(app).get("/api/v1/announcements/active").set(auth(staffBToken));
    expect(bActive.body.data.items.some((i: { title: string }) => i.title === "A店专属通知")).toBe(
      false,
    );

    const bList = await request(app).get("/api/v1/announcements").set(auth(staffBToken));
    expect(bList.body.data.items.some((i: { title: string }) => i.title === "A店专属通知")).toBe(
      false,
    );
  });

  it("已读回执：标记后 read=true 且在列表里保持；重复标记幂等", async () => {
    const list = await request(app).get("/api/v1/announcements").set(auth(staffAToken));
    const target = list.body.data.items.find((i: { title: string }) => i.title === "今天下午例会");
    expect(target.read).toBe(false);

    const first = await request(app)
      .post(`/api/v1/announcements/${target.id}/read`)
      .set(auth(staffAToken));
    expect(first.status).toBe(200);
    const second = await request(app)
      .post(`/api/v1/announcements/${target.id}/read`)
      .set(auth(staffAToken));
    expect(second.status).toBe(200);

    const after = await request(app).get("/api/v1/announcements").set(auth(staffAToken));
    const updated = after.body.data.items.find((i: { id: string }) => i.id === target.id);
    expect(updated.read).toBe(true);
  });

  it("撤回后立即从 active 和员工列表消失，管理列表仍可见且状态为已撤回", async () => {
    const created = await request(app)
      .post("/api/v1/announcements")
      .set(auth(superToken))
      .send({ title: "临时通知", body: "马上删", startAt: iso(-60_000), endAt: iso(3_600_000) });
    const id = created.body.data.id as string;

    const revoked = await request(app).delete(`/api/v1/announcements/${id}`).set(auth(superToken));
    expect(revoked.status).toBe(200);
    expect(revoked.body.data.status).toBe("REVOKED");

    const active = await request(app).get("/api/v1/announcements/active").set(auth(staffAToken));
    expect(active.body.data.items.some((i: { id: string }) => i.id === id)).toBe(false);

    const list = await request(app).get("/api/v1/announcements").set(auth(staffAToken));
    expect(list.body.data.items.some((i: { id: string }) => i.id === id)).toBe(false);

    const manage = await request(app).get("/api/v1/announcements/manage").set(auth(superToken));
    expect(manage.status).toBe(200);
    const row = manage.body.data.items.find((i: { id: string }) => i.id === id);
    expect(row.status).toBe("REVOKED");

    const staffManage = await request(app)
      .get("/api/v1/announcements/manage")
      .set(auth(staffAToken));
    expect(staffManage.status).toBe(403);

    const managerDelete = await request(app)
      .delete(`/api/v1/announcements/${id}`)
      .set(auth(managerAToken));
    expect(managerDelete.status).toBe(403);
  });
});
