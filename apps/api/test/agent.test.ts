/**
 * 集成测试：Agent 后端——角色驱动的上下文与工具、顾客落库、内部不落库、越权隔离。
 *
 * 策略：注入 fake AgentFactory，跳过真实 LLM 调用；身份通过 ALS 注入；
 * 顾客会话落库走真实 PostgreSQL 测试库（restaurant_test）。
 * 重点不是「能对话」，而是证明安全边界：角色/门店/归属由服务端推导，客户端无法越权。
 */
import { randomUUID } from "node:crypto";
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import {
  AGENT_CONTEXT_DEFAULTS,
  AGENT_UI_ACTIONS,
  ERROR_CODES,
  ROLE_CODES,
  agentSessionIdParamSchema,
  type AgentRole,
} from "@restaurant/shared";
import type { AgentEvent, AgentMessage, AgentTool } from "@earendil-works/pi-agent-core";
import { createApp } from "../src/app.js";
import { als } from "../src/core/context/als.js";
import { BusinessError } from "../src/core/errors/business.error.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";
import { createToolsForRole } from "../src/modules/agent/agent.tools.js";
import { buildSystemPrompt } from "../src/modules/agent/agent.prompt.js";
import { resolveAgentRole } from "../src/modules/agent/agent.role-config.js";
import { createAgentService } from "../src/modules/agent/agent.instance.js";
import type { AgentFactory, AgentFactoryInput, AgentLike } from "../src/modules/agent/agent.types.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
let storeId = "";
let superToken = "";
let superEmployeeNo = "";
let seq = 0;

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

async function login(employeeNo: string, password: string): Promise<string> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200) throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data.accessToken as string;
}

function employeeCtx(roles: string[], userId = "u-test", extra: Record<string, unknown> = {}) {
  return {
    requestId: "test",
    identityType: "employee" as const,
    userId,
    roles: roles as never,
    ...extra,
  };
}

function customerCtx(guestId: string, sid = "guest-session") {
  return {
    requestId: "test",
    identityType: "customer" as const,
    guestId,
    guestSessionId: sid,
    storeId,
  };
}

/** 记录每次工厂调用，便于断言工具裁剪与 windowSize */
interface FactorySpy {
  calls: AgentFactoryInput[];
  lastAgent: AgentLike | undefined;
}

/**
 * 构造 fake AgentFactory：
 * - prompt() 追加 user + assistant 消息到 state.messages；
 * - 触发 message_update(text_delta) → onDelta，触发 agent_end → UI Action 捕获；
 * - 支持注入「上一轮历史」以验证窗口裁剪与落库。
 */
function makeFakeFactory(
  spy: FactorySpy,
  opts: { uiAction?: boolean; uiActionType?: string; reply?: string } = {},
): AgentFactory {
  return (input) => {
    spy.calls.push(input);
    const messages: AgentMessage[] = [...input.history];
    const subs: Array<(e: AgentEvent) => void> = [];
    const agent: AgentLike = {
      state: { messages },
      subscribe(fn) {
        subs.push(fn);
        return () => {
          const i = subs.indexOf(fn);
          if (i >= 0) subs.splice(i, 1);
        };
      },
      async prompt(text) {
        const userMsg = { role: "user" as const, content: text };
        const reply = opts.reply ?? "测试回复";
        const assistantMsg = {
          role: "assistant" as const,
          content: [{ type: "text" as const, text: reply }],
        };
        messages.push(userMsg, assistantMsg);
        for (const sub of subs) {
          sub({
            type: "message_update",
            message: assistantMsg,
            assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: reply, partial: assistantMsg },
          } as AgentEvent);
        }
        if (opts.uiAction) {
          // 真实 pi 会把 toolResult 加入 state.messages，fake 同样模拟
          const toolResult = {
            role: "toolResult" as const,
            toolCallId: "tc-1",
            toolName: "search_store_menu",
            content: [{ type: "text" as const, text: "ok" }],
            isError: false,
            details: {
              _uiAction: {
                type: opts.uiActionType ?? AGENT_UI_ACTIONS[0],
                payload: { items: [{ name: "测试菜" }] },
              },
              secret: "should-be-stripped",
            },
          } as AgentMessage;
          messages.push(toolResult);
        }
        for (const sub of subs) sub({ type: "agent_end", messages: [...messages] } as AgentEvent);
      },
    };
    spy.lastAgent = agent;
    return agent;
  };
}

function newService(factory: AgentFactory) {
  return createAgentService({
    modelConfig: { provider: "deepseek", modelName: "deepseek-v4-flash", apiKey: "test" },
    model: { id: "fake-model" } as never,
    agentFactory: factory,
  });
}

beforeAll(async () => {
  await pool.query(
    "TRUNCATE TABLE agent_messages, agent_conversations, order_adjustment_items, order_adjustments, order_items, orders, store_goods, goods_scope, goods, categories, stores, org_closure, org_units, refresh_tokens, employees RESTART IDENTITY CASCADE",
  );
  const hq = await seedHq();
  const seeded = await seedSuperAdmin();
  superEmployeeNo = seeded.employeeNo;
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [superEmployeeNo]);
  superToken = await login(superEmployeeNo, SUPER_PASSWORD);

  const unit = await request(app)
    .post("/api/v1/store/org-units")
    .set(auth(superToken))
    .send({ code: "AGENT_TEST_STORE", name: "Agent测试店", type: "STORE", parentId: hq.id });
  expect(unit.status).toBe(201);
  const store = await request(app)
    .post("/api/v1/store/stores")
    .set(auth(superToken))
    .send({ orgUnitId: unit.body.data.id });
  expect(store.status).toBe(201);
  storeId = store.body.data.id as string;
});

describe("resolveAgentRole 角色推导", () => {
  it("顾客恒为 customer", async () => {
    const role = await als.run(customerCtx("g-role"), () => resolveAgentRole());
    expect(role).toBe("customer");
  });

  it("超管 > 财务 > 门店职能线优先级固定", async () => {
    expect(
      await als.run(employeeCtx([ROLE_CODES.SUPER_ADMIN, ROLE_CODES.FINANCE]), () => resolveAgentRole()),
    ).toBe("super_admin");
    expect(await als.run(employeeCtx([ROLE_CODES.FINANCE]), () => resolveAgentRole())).toBe("finance");
    expect(await als.run(employeeCtx([ROLE_CODES.STAFF]), () => resolveAgentRole())).toBe("staff");
  });

  it("无角色身份 fail-close 拒绝", () => {
    expect(() => als.run(employeeCtx([]), () => resolveAgentRole())).toThrowError(
      expect.objectContaining({ bizCode: ERROR_CODES.FORBIDDEN, httpStatus: 403 }),
    );
  });
});

describe("createToolsForRole 能力裁剪", () => {
  it("每类角色只拿到自己的工具集，未知角色为空", () => {
    const names = (role: AgentRole) => createToolsForRole(role).map((t: AgentTool) => t.name);
    expect(names("customer")).toEqual(["search_store_menu"]);
    expect(names("staff")).toEqual(expect.arrayContaining(["list_store_dishes", "get_store_sales"]));
    expect(names("staff")).not.toContain("get_store_comparison");
    expect(names("finance")).toEqual(expect.arrayContaining(["get_store_comparison", "get_sales_trend"]));
    expect(names("finance")).not.toContain("list_store_dishes");
    expect(names("super_admin")).toContain("get_store_sales");
    expect(names("unknown_role" as AgentRole)).toEqual([]);
  });
});

describe("系统提示词：固定结构 + 动态能力注入", () => {
  const SECTIONS = ["# 角色", "# 行为准则", "# 可用能力", "# 工作方式", "# 禁止"];

  it("所有角色共用固定五段式结构，公共准则只维护一份", () => {
    for (const role of ["customer", "staff", "finance", "super_admin"] as AgentRole[]) {
      const prompt = buildSystemPrompt(role, createToolsForRole(role));
      // 五段齐全且顺序固定
      let cursor = -1;
      for (const section of SECTIONS) {
        const at = prompt.indexOf(section);
        expect(at, `${role} 缺少分节 ${section}`).toBeGreaterThan(-1);
        expect(at, `${role} 分节顺序错乱 ${section}`).toBeGreaterThan(cursor);
        cursor = at;
      }
      // 公共准则四句话都在（单一事实源注入）
      expect(prompt).toContain("数据真实");
      expect(prompt).toContain("严守边界");
      expect(prompt).toContain("工具纪律");
      expect(prompt).toContain("精简作答");
    }
  });

  it("能力清单由实际工具集动态生成，与角色裁剪同源", () => {
    const customerPrompt = buildSystemPrompt("customer", createToolsForRole("customer"));
    const financePrompt = buildSystemPrompt("finance", createToolsForRole("finance"));

    // 顾客提示词声明的工具 = 顾客真实持有的工具
    expect(customerPrompt).toContain("search_store_menu");
    expect(customerPrompt).not.toContain("get_store_comparison");
    // 财务提示词声明的工具 = 财务真实持有的工具
    expect(financePrompt).toContain("get_store_comparison");
    expect(financePrompt).toContain("get_sales_trend");
    expect(financePrompt).not.toContain("search_store_menu");
  });

  it("能力表随传入工具集变化（提示词与工具单一事实源）", () => {
    // 同一角色，显式传入不同工具集，能力段应随之变化
    const withTools = buildSystemPrompt("customer", createToolsForRole("customer"));
    const withoutTools = buildSystemPrompt("customer", []);
    expect(withTools).toContain("search_store_menu");
    expect(withoutTools).toContain("没有可用工具");
    expect(withoutTools).not.toContain("search_store_menu");
  });

  it("未知角色 fail-close，不返回空壳提示词", () => {
    expect(() => buildSystemPrompt("unknown_role" as AgentRole, [])).toThrow(/未知的助手角色/);
  });
});

describe("chat 落库与上下文策略", () => {
  it("顾客会话落库：会话头 + 消息写入，窗口策略为 persist", async () => {
    seq += 1;
    const guestId = `g-persist-${seq}`;
    const sid = randomUUID();
    const spy: FactorySpy = { calls: [], lastAgent: undefined };
    const service = newService(makeFakeFactory(spy, { uiAction: true }));

    const result = await als.run(customerCtx(guestId), () =>
      service.chat({ sessionId: sid, message: "有什么菜" }),
    );

    expect(result.agentRole).toBe("customer");
    expect(result.messages.length).toBeGreaterThan(0);
    expect(result.uiActions?.[0]?.type).toBe(AGENT_UI_ACTIONS[0]);
    expect(spy.calls[0]?.windowSize).toBe(AGENT_CONTEXT_DEFAULTS.WINDOW_SIZE);

    const conv = await pool.query("SELECT * FROM agent_conversations WHERE id = $1", [sid]);
    expect(conv.rows).toHaveLength(1);
    expect(conv.rows[0].guest_id).toBe(guestId);
    expect(conv.rows[0].store_id).toBe(storeId);
    expect(conv.rows[0].actor_type).toBe("CUSTOMER");
    const msgs = await pool.query("SELECT * FROM agent_messages WHERE conversation_id = $1 ORDER BY seq", [sid]);
    expect(msgs.rows.length).toBeGreaterThanOrEqual(2);
    expect(msgs.rows[0].role).toBe("user");
    // content 列必须存完整消息对象（带 role），否则 loadHistory 无法无损重建 pi 上下文（P0）
    expect(msgs.rows[0].content).toMatchObject({ role: "user" });
  });

  it("内部人员对话不落库，且窗口策略 persist=false", async () => {
    seq += 1;
    const sid = randomUUID();
    const spy: FactorySpy = { calls: [], lastAgent: undefined };
    const service = newService(makeFakeFactory(spy));

    const result = await als.run(employeeCtx([ROLE_CODES.FINANCE], `u-internal-${seq}`), () =>
      service.chat({ sessionId: sid, message: "看下报表" }),
    );

    expect(result.agentRole).toBe("finance");
    const conv = await pool.query("SELECT * FROM agent_conversations WHERE id = $1", [sid]);
    expect(conv.rows).toHaveLength(0);
    // 内部会话只进内存缓存
    expect(spy.lastAgent).toBeDefined();
  });

  it("顾客下一轮从库加载历史（同一 sessionId 续接）", async () => {
    seq += 1;
    const guestId = `g-continue-${seq}`;
    const sid = randomUUID();
    const spy: FactorySpy = { calls: [], lastAgent: undefined };
    const service = newService(makeFakeFactory(spy));

    await als.run(customerCtx(guestId), () => service.chat({ sessionId: sid, message: "第一轮" }));
    await als.run(customerCtx(guestId), () => service.chat({ sessionId: sid, message: "第二轮" }));

    // 第二次工厂调用收到的 history 应包含第一轮消息（来自库，非内存）
    expect(spy.calls).toHaveLength(2);
    const history = spy.calls[1]!.history;
    expect(history.length).toBeGreaterThanOrEqual(2);
    // 关键断言：history 必须是结构合法的 pi 消息（带 role/content），
    // 而不是裸正文数组——否则真实 pi 会因畸形 history 报错，此前的假测试只查 length 漏掉了。
    for (const m of history) {
      expect(["user", "assistant", "toolResult"]).toContain(m.role);
      expect(m).toHaveProperty("content");
    }
    const msgs = await pool.query("SELECT * FROM agent_messages WHERE conversation_id = $1 ORDER BY seq", [sid]);
    expect(msgs.rows.length).toBeGreaterThanOrEqual(4);
  });

  it("并发同 sessionId 建会话幂等：不触发主键冲突，只有一条会话", async () => {
    seq += 1;
    const guestId = `g-race-${seq}`;
    const sid = randomUUID();
    const spy: FactorySpy = { calls: [], lastAgent: undefined };
    const service = newService(makeFakeFactory(spy));

    // 同一 guestId + 同一 sessionId 并发两请求
    const ctx = customerCtx(guestId);
    const results = await Promise.all([
      als.run(ctx, () => service.chat({ sessionId: sid, message: "并发A" })),
      als.run(ctx, () => service.chat({ sessionId: sid, message: "并发B" })),
    ]);
    expect(results).toHaveLength(2);
    expect(results.every((r) => r.sessionId === sid)).toBe(true);

    const conv = await pool.query("SELECT * FROM agent_conversations WHERE id = $1", [sid]);
    expect(conv.rows).toHaveLength(1);
    // 两条消息轮次串行落库，seq 连续无冲突
    const msgs = await pool.query("SELECT seq FROM agent_messages WHERE conversation_id = $1 ORDER BY seq", [sid]);
    const seqs = msgs.rows.map((r) => r.seq);
    expect(seqs).toEqual(seqs.map((_, i) => i + 1));
    // message_count 是 seq 的权威来源：必须与实际落库行数一致，否则下一轮 seq 会漂移
    expect(conv.rows[0].message_count).toBe(msgs.rows.length);
  });
});

describe("越权与隔离", () => {
  it("顾客只能读自己 guestId 的会话，他人会话返回 404", async () => {
    seq += 1;
    const ownerGuest = `g-owner-${seq}`;
    const sid = randomUUID();
    const spy: FactorySpy = { calls: [], lastAgent: undefined };
    const service = newService(makeFakeFactory(spy));
    await als.run(customerCtx(ownerGuest), () => service.chat({ sessionId: sid, message: "建会话" }));

    // 同门店、不同 guestId：不得读取
    const otherCtx = { ...customerCtx(`g-other-${seq}`), storeId };
    await expect(
      als.run(otherCtx, () => service.getSession(sid)),
    ).rejects.toMatchObject({ bizCode: ERROR_CODES.NOT_FOUND, httpStatus: 404 });
  });

  it("顾客会话强制绑定令牌门店，不可用客户端参数越店", async () => {
    seq += 1;
    const guestId = `g-store-${seq}`;
    const sid = randomUUID();
    const spy: FactorySpy = { calls: [], lastAgent: undefined };
    const service = newService(makeFakeFactory(spy));
    const ctx = customerCtx(guestId);
    // 即便注入了 scopeStoreIds 干扰，顾客 scope 也只认 storeId
    await als.run({ ...ctx, scopeStoreIds: ["other-store"] }, () =>
      service.chat({ sessionId: sid, message: "点菜" }),
    );
    const conv = await pool.query("SELECT store_id FROM agent_conversations WHERE id = $1", [sid]);
    expect(conv.rows[0].store_id).toBe(storeId);
  });

  it("内部人员不允许查询落库会话历史", async () => {
    seq += 1;
    const service = newService(makeFakeFactory({ calls: [], lastAgent: undefined }));
    await expect(
      als.run(employeeCtx([ROLE_CODES.FINANCE], `u-hist-${seq}`), () => service.getSession("any")),
    ).rejects.toMatchObject({ bizCode: ERROR_CODES.FORBIDDEN, httpStatus: 403 });
  });
});

describe("SSE / 路由鉴权隔离", () => {
  it("顾客令牌与员工令牌不可互用：员工令牌打顾客路由被拒", async () => {
    const res = await request(app)
      .post("/api/v1/agent/guest/chat")
      .set(auth(superToken))
      .send({ sessionId: "s-x", message: "hi" });
    expect(res.status).toBe(401);
  });

  it("顾客路由缺少令牌被拒 401", async () => {
    const res = await request(app)
      .post("/api/v1/agent/guest/chat")
      .send({ sessionId: "s-x", message: "hi" });
    expect(res.status).toBe(401);
  });

  it("员工路由缺少令牌被拒 401", async () => {
    const res = await request(app)
      .post("/api/v1/agent/chat")
      .send({ sessionId: "s-x", message: "hi" });
    expect(res.status).toBe(401);
  });

  it("入参非法（空消息）被 schema 拦为 400", async () => {
    const res = await request(app)
      .post("/api/v1/agent/chat")
      .set(auth(superToken))
      .send({ sessionId: "s-x", message: "" });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(ERROR_CODES.VALIDATION_FAILED);
  });

  it("未改密员工访问 Agent 业务接口被硬拦 403", async () => {
    const created = await request(app)
      .post("/api/v1/employees")
      .set(auth(superToken))
      .send({
        name: "未改密员工",
        phone: `139${String(Date.now()).slice(-8)}`,
        roles: [ROLE_CODES.STAFF],
        storeId,
        hireDate: "2026-01-01",
        monthlySalary: 5000,
        initialPassword: "Init@123456",
      });
    expect(created.status).toBe(201);
    const firstToken = await login(created.body.data.employeeNo, "Init@123456");
    const res = await request(app)
      .post("/api/v1/agent/chat")
      .set(auth(firstToken))
      .send({ sessionId: "s-x", message: "hi" });
    expect(res.status).toBe(403);
  });
});

describe("会话 ID 契约校验", () => {
  it("会话详情路径参数拒绝非 UUID（防止落到 PG uuid 列触发 500）", () => {
    expect(agentSessionIdParamSchema.safeParse({ id: randomUUID() }).success).toBe(true);
    expect(agentSessionIdParamSchema.safeParse({ id: "not-a-uuid" }).success).toBe(false);
    expect(agentSessionIdParamSchema.safeParse({ id: "s-x" }).success).toBe(false);
  });
});

describe("UI Action 与持久化细节", () => {
  it("toolResult 落库为完整精简消息，details 只留 _uiAction 且剥离敏感字段", async () => {
    seq += 1;
    const guestId = `g-detail-${seq}`;
    const sid = randomUUID();
    const spy: FactorySpy = { calls: [], lastAgent: undefined };
    const service = newService(makeFakeFactory(spy, { uiAction: true }));
    await als.run(customerCtx(guestId), () => service.chat({ sessionId: sid, message: "展示" }));

    const msgs = await pool.query(
      "SELECT * FROM agent_messages WHERE conversation_id = $1 AND role = 'toolResult'",
      [sid],
    );
    expect(msgs.rows).toHaveLength(1);
    // content 列存的是完整精简消息对象（供 loadHistory 无损重建）
    const stored = msgs.rows[0].content as { role: string; content: unknown; details?: Record<string, unknown> };
    expect(stored.role).toBe("toolResult");
    expect(stored.content).toBeDefined();
    // details 经 toPersistable 精简：只保留白名单 _uiAction，secret 被剥离
    expect(Object.keys(stored.details ?? {})).toEqual(["_uiAction"]);
    expect(JSON.stringify(stored)).not.toContain("secret");
  });

  it("getSession 对外只返回正文，不暴露嵌套的完整存储对象", async () => {
    seq += 1;
    const guestId = `g-view-${seq}`;
    const sid = randomUUID();
    const spy: FactorySpy = { calls: [], lastAgent: undefined };
    const service = newService(makeFakeFactory(spy));
    await als.run(customerCtx(guestId), () => service.chat({ sessionId: sid, message: "看历史" }));

    const detail = await als.run(customerCtx(guestId), () => service.getSession(sid));
    const userMsg = detail.messages.find((m) => m.role === "user");
    expect(userMsg).toBeDefined();
    // 对外 content 应是正文（字符串或内容块数组），不是 { role, content, ... } 完整对象
    expect(userMsg!.content).not.toHaveProperty("role");
    expect(JSON.stringify(userMsg!.content)).toContain("看历史");
  });

  it("UI Action 白名单：非契约 type 被服务端过滤，不下发", async () => {
    seq += 1;
    const guestId = `g-whitelist-${seq}`;
    const sid = randomUUID();
    const spy: FactorySpy = { calls: [], lastAgent: undefined };
    // 工具/模型自报了一个不在白名单的 type，服务端必须拒绝
    const service = newService(makeFakeFactory(spy, { uiAction: true, uiActionType: "dangerouslyRenderHtml" }));
    const result = await als.run(customerCtx(guestId), () =>
      service.chat({ sessionId: sid, message: "展示非法卡片" }),
    );
    expect(result.uiActions).toBeUndefined();
  });
});
