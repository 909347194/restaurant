/**
 * 集成测试：公告（店长 + 总部职能域可发布，Web / App 共用接口；员工按范围只读）。
 * 覆盖：普通员工 403；店长可发本店、不能发全公司/别店；总部发 ALL / 指定多店（STORES）；
 *       署名快照（createdByTitle）、撤回留痕（revokedByName）、管理列表按数据范围；
 *       生效时间窗（未开始/生效中/已过期只在 active 里区分）；已读回执幂等；撤回后立即消失；非法入参 400；未登录 401。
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

  it("普通员工不能发布（403），即使带完整合法入参", async () => {
    // 2026-12-21 口径：发公告 = 店长 + 总部职能域；普通员工即使指定本店也 403
    const body = {
      title: "员工想发",
      body: "内容",
      storeId: storeAId,
      startAt: iso(-60_000),
      endAt: iso(3_600_000),
    };
    const res = await request(app).post("/api/v1/announcements").set(auth(staffAToken)).send(body);
    expect(res.status).toBe(403);
  });

  it("店长默认拥有发布权限：只能发本店范围；不发门店（=全部门店）或显式 scopeType=ALL 一律 403", async () => {
    const implicitAll = await request(app)
      .post("/api/v1/announcements")
      .set(auth(managerAToken))
      .send({
        title: "店长想发全公司",
        body: "内容",
        startAt: iso(-60_000),
        endAt: iso(3_600_000),
      });
    expect(implicitAll.status).toBe(403);
    expect(implicitAll.body.message).toContain("总部");

    const explicitAll = await request(app)
      .post("/api/v1/announcements")
      .set(auth(managerAToken))
      .send({
        title: "店长想发全公司2",
        body: "内容",
        scopeType: "ALL",
        startAt: iso(-60_000),
        endAt: iso(3_600_000),
      });
    expect(explicitAll.status).toBe(403);
    expect(explicitAll.body.message).toContain("总部");
  });

  it("店长发本店公告：201，范围与署名快照落库；跨店 / 混合多店 403（不做部分放行）", async () => {
    const post = (payload: Record<string, unknown>) =>
      request(app)
        .post("/api/v1/announcements")
        .set(auth(managerAToken))
        .send({
          title: "店长发布本店通知",
          body: "内容",
          startAt: iso(-60_000),
          endAt: iso(3_600_000),
          ...payload,
        });
    try {
      // 旧字段写法（storeId）兼容：本店发布成功
      const own = await post({ storeId: storeAId });
      expect(own.status).toBe(201);
      expect(own.body.data.scopeType).toBe("STORES");
      expect(own.body.data.stores).toEqual([{ id: storeAId, name: "公告测试A店" }]);
      expect(own.body.data.createdByName).toBe("公告店长A");
      expect(own.body.data.createdByTitle).toBe("公告测试A店 · 店长");

      // 新字段写法：scopeType=STORES + storeIds=[本店]
      const ownNew = await post({
        title: "店长发布本店通知2",
        scopeType: "STORES",
        storeIds: [storeAId],
      });
      expect(ownNew.status).toBe(201);
      expect(ownNew.body.data.stores.map((s: { id: string }) => s.id)).toEqual([storeAId]);

      // 范围外门店：403（不得越店）
      const other = await post({
        title: "店长想发别店",
        scopeType: "STORES",
        storeIds: [storeBId],
      });
      expect(other.status).toBe(403);
      // 多门店里混入范围外门店：整体 403（不做部分放行）
      const mixed = await post({
        title: "店长想发多店",
        scopeType: "STORES",
        storeIds: [storeAId, storeBId],
      });
      expect(mixed.status).toBe(403);
    } finally {
      // 本用例发出去的公告会进 A 店 active，必须清掉，否则污染后续「时间窗」用例的标题断言
      await pool.query("delete from announcements where title like $1", ["店长发布本店通知%"]);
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

describe("公告：多店范围、署名与撤回留痕（2026-12-21 新口径）", () => {
  it("总部超管发指定多店公告：目标店可见、非目标店不可见；署名快照「总部 · 超级管理员」", async () => {
    const storeCId = await newStore("ANN_C", "公告测试C店");
    const staffCToken = await activeEmployee("公告员工C", ROLE_CODES.STAFF, storeCId);
    const res = await request(app)
      .post("/api/v1/announcements")
      .set(auth(superToken))
      .send({
        title: "AB 两店联发",
        body: "只发 A、B",
        scopeType: "STORES",
        storeIds: [storeAId, storeBId],
        startAt: iso(-60_000),
        endAt: iso(3_600_000),
      });
    expect(res.status).toBe(201);
    expect(res.body.data.scopeType).toBe("STORES");
    expect(res.body.data.createdByTitle).toBe("总部 · 超级管理员");
    expect(res.body.data.stores.map((s: { id: string }) => s.id).sort()).toEqual(
      [storeAId, storeBId].sort(),
    );

    for (const token of [staffAToken, staffBToken]) {
      const active = await request(app).get("/api/v1/announcements/active").set(auth(token));
      expect(active.body.data.items.some((i: { title: string }) => i.title === "AB 两店联发")).toBe(
        true,
      );
    }
    const cActive = await request(app).get("/api/v1/announcements/active").set(auth(staffCToken));
    expect(cActive.body.data.items.some((i: { title: string }) => i.title === "AB 两店联发")).toBe(
      false,
    );

    // 非目标店不能标记已读（按不存在 404，不泄露存在性）
    const targetId = res.body.data.id as string;
    const cRead = await request(app)
      .post(`/api/v1/announcements/${targetId}/read`)
      .set(auth(staffCToken));
    expect(cRead.status).toBe(404);
  });

  it("范围入参校验：ALL 同时带 storeIds → 400；STORES 但 storeIds 为空 → 400", async () => {
    const both = await request(app)
      .post("/api/v1/announcements")
      .set(auth(superToken))
      .send({
        title: "非法组合",
        body: "x",
        scopeType: "ALL",
        storeIds: [storeAId],
        startAt: iso(-60_000),
        endAt: iso(3_600_000),
      });
    expect(both.status).toBe(400);

    const empty = await request(app)
      .post("/api/v1/announcements")
      .set(auth(superToken))
      .send({
        title: "空范围",
        body: "x",
        scopeType: "STORES",
        storeIds: [],
        startAt: iso(-60_000),
        endAt: iso(3_600_000),
      });
    expect(empty.status).toBe(400);
  });

  it("管理列表按数据范围：店长只看到自己店的 STORES 公告（不含全公司公告、不含别店公告）", async () => {
    const own = await request(app)
      .post("/api/v1/announcements")
      .set(auth(managerAToken))
      .send({
        title: "店长管理范围验证",
        body: "x",
        scopeType: "STORES",
        storeIds: [storeAId],
        startAt: iso(-60_000),
        endAt: iso(3_600_000),
      });
    expect(own.status).toBe(201);

    const allRes = await request(app)
      .post("/api/v1/announcements")
      .set(auth(superToken))
      .send({ title: "全公司置顶", body: "ALL", startAt: iso(-60_000), endAt: iso(3_600_000) });
    const otherRes = await request(app)
      .post("/api/v1/announcements")
      .set(auth(superToken))
      .send({
        title: "仅B店通知",
        body: "B only",
        scopeType: "STORES",
        storeIds: [storeBId],
        startAt: iso(-60_000),
        endAt: iso(3_600_000),
      });
    expect(allRes.status).toBe(201);
    expect(otherRes.status).toBe(201);

    const manage = await request(app).get("/api/v1/announcements/manage").set(auth(managerAToken));
    expect(manage.status).toBe(200);
    const titles = manage.body.data.items.map((i: { title: string }) => i.title);
    expect(titles).toContain("店长管理范围验证");
    expect(titles).not.toContain("全公司置顶");
    expect(titles).not.toContain("仅B店通知");

    // 总部跨店管理列表能看到全部
    const hqManage = await request(app).get("/api/v1/announcements/manage").set(auth(superToken));
    const hqTitles = hqManage.body.data.items.map((i: { title: string }) => i.title);
    expect(hqTitles).toContain("全公司置顶");
    expect(hqTitles).toContain("仅B店通知");
  });

  it("撤回留痕：店长不能撤回全公司公告（403）；超管撤回记撤回人；店长可撤回本店公告", async () => {
    const allRes = await request(app)
      .post("/api/v1/announcements")
      .set(auth(superToken))
      .send({ title: "待撤回全公司", body: "x", startAt: iso(-60_000), endAt: iso(3_600_000) });
    expect(allRes.status).toBe(201);
    const allId = allRes.body.data.id as string;

    const notAllowed = await request(app)
      .delete(`/api/v1/announcements/${allId}`)
      .set(auth(managerAToken));
    expect(notAllowed.status).toBe(403);

    const revoked = await request(app)
      .delete(`/api/v1/announcements/${allId}`)
      .set(auth(superToken));
    expect(revoked.status).toBe(200);
    expect(typeof revoked.body.data.revokedByName).toBe("string");
    expect(revoked.body.data.revokedByName.length).toBeGreaterThan(0);

    const manage = await request(app).get("/api/v1/announcements/manage").set(auth(superToken));
    const row = manage.body.data.items.find((i: { id: string }) => i.id === allId);
    expect(row.status).toBe("REVOKED");
    expect(row.revokedByName).toBe(revoked.body.data.revokedByName);

    // 撤回操作日志自包含审计信息：范围（ALL）、原署名快照、撤回人与时间、来源端 web
    const revokeLog = await pool.query(
      `SELECT action, "after", source, operator_name FROM operation_logs
        WHERE action = 'ANNOUNCEMENT_REVOKE' AND target_id = $1`,
      [allId],
    );
    expect(revokeLog.rows).toHaveLength(1);
    expect(revokeLog.rows[0].operator_name).toBe(revoked.body.data.revokedByName);
    expect(revokeLog.rows[0].source).toBe("web");
    expect(revokeLog.rows[0].after).toMatchObject({
      title: "待撤回全公司",
      scopeType: "ALL",
      storeIds: [],
      createdByName: row.createdByName,
      createdByTitle: row.createdByTitle,
      revokedByName: revoked.body.data.revokedByName,
    });
    expect(revokeLog.rows[0].after.createdByTitle).toContain("总部");

    // 店长撤回自己发的本店公告：成功且记撤回人
    const ownRes = await request(app)
      .post("/api/v1/announcements")
      .set(auth(managerAToken))
      .send({
        title: "店长待撤回本店",
        body: "x",
        scopeType: "STORES",
        storeIds: [storeAId],
        startAt: iso(-60_000),
        endAt: iso(3_600_000),
      });
    expect(ownRes.status).toBe(201);
    const ownRevoked = await request(app)
      .delete(`/api/v1/announcements/${ownRes.body.data.id}`)
      .set(auth(managerAToken));
    expect(ownRevoked.status).toBe(200);
    expect(ownRevoked.body.data.revokedByName).toBe("公告店长A");
  });
});
