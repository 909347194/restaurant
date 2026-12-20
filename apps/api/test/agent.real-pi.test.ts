/**
 * 真实 pi Agent 端到端链路测试（不使用 fake AgentFactory）。
 *
 * 目的：验证服务层对 pi 事件/工具/上下文的假设在真实运行时成立——
 * 这些是 fake 测试无法覆盖、却会让生产静默失效的高风险点：
 * 1. 事件名正确：message_update(text_delta) / tool_execution_start / tool_execution_end / agent_end；
 * 2. 工具真实执行且 ALS 可见：工具内部 getSalesReport 依赖 resolveStoreScope 读 ALS；
 * 3. agent_end.messages 含 toolResult，details 保留 _uiAction（UI Action 捕获的前提）；
 * 4. 多轮 toolCall 后模型能继续输出文本（agent loop 正确收敛）。
 *
 * 用 pi 自带的 faux provider 编排响应，不调用真实 LLM。
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import {
  fauxAssistantMessage,
  fauxText,
  fauxToolCall,
  registerFauxProvider,
  type FauxProviderRegistration,
} from "@earendil-works/pi-ai";
import { als } from "../src/core/context/als.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";
import { AgentService } from "../src/modules/agent/agent.service.js";
import { ROLE_CODES } from "@restaurant/shared";

let storeId = "";
let faux: FauxProviderRegistration;

function superCtx() {
  return {
    requestId: "real-pi-test",
    identityType: "employee" as const,
    userId: `u-real-${randomUUID()}`,
    roles: [ROLE_CODES.SUPER_ADMIN] as never,
  };
}

beforeAll(async () => {
  await pool.query(
    "TRUNCATE TABLE agent_messages, agent_conversations, order_adjustment_items, order_adjustments, order_items, orders, store_goods, goods_scope, goods, categories, stores, org_closure, org_units, employees RESTART IDENTITY CASCADE",
  );
  const hq = await seedHq();
  await seedSuperAdmin();
  const unit = await pool.query(
    "INSERT INTO org_units (id, code, name, type, parent_id) VALUES (gen_random_uuid(), 'REAL_PI_STORE', '真实链路测试店', 'STORE', $1) RETURNING id",
    [hq.id],
  );
  const inserted = await pool.query(
    "INSERT INTO stores (id, org_unit_id, name, status) VALUES (gen_random_uuid(), $1, '真实链路测试店', 'ACTIVE') RETURNING id",
    [unit.rows[0].id],
  );
  storeId = inserted.rows[0].id;
  faux = registerFauxProvider({ tokensPerSecond: 0 });
});

describe("真实 pi Agent 端到端链路", () => {
  it("工具真实执行 + ALS 可见 + 事件名正确 + UI Action 从真实 toolResult 捕获", async () => {
    // 第 1 轮：模型请求调用销售工具；第 2 轮：模型给出文本结论。
    faux.setResponses([
      fauxAssistantMessage(
        [fauxToolCall("get_store_sales", { startDate: "2026-12-01", endDate: "2026-12-20" })],
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage("已为你查询销售报表。"),
    ]);

    const deltas: string[] = [];
    const toolEvents: string[] = [];
    const service = new AgentService({
      modelConfig: { provider: "faux", modelName: "faux-1", apiKey: "" },
      model: faux.getModel("faux-1") as never,
    });

    const result = await als.run(superCtx(), () =>
      service.chat({
        sessionId: randomUUID(),
        message: "查一下本月销售",
        onDelta: (t) => deltas.push(t),
        onToolEvent: (e) => toolEvents.push(e.type),
      }),
    );

    // 工具真的执行了（否则不会进入第 2 轮文本）。
    expect(toolEvents).toContain("tool_start");
    expect(toolEvents).toContain("tool_end");
    // 文本增量事件名/回调正确："已为你查询销售报表。" 被切成多个 delta。
    expect(deltas.length).toBeGreaterThan(0);
    expect(deltas.join("")).toContain("销售报表");

    // 结果含第 2 轮 assistant 文本 + 工具结果消息。
    expect(result.messages.some((m) => m.role === "assistant")).toBe(true);
    expect(result.messages.some((m) => m.role === "toolResult")).toBe(true);

    // UI Action 从真实工具结果的 details._uiAction 捕获（来自 get_store_sales 的 showMetricCards）。
    expect(result.uiActions?.some((a) => a.type === "showMetricCards")).toBe(true);

    faux.unregister();
  });
});
