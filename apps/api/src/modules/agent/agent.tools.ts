/**
 * Agent 工具工厂：能力由角色裁剪。
 * 设计原则（对齐 06-AI Agent设计 §9）：
 * - 一个工具一个清晰业务任务；参数用 TypeBox 校验，枚举/分页/上限齐全；
 * - 工具只封装现有业务 service/repo，不直连数据库、不拼 SQL；
 * - 门店范围由 service 层的 resolveStoreScope / 顾客令牌绑定保证，工具不自行扩大；
 * - 顾客工具只返回公开字段（复用 buildConsumerMenu），不含成本/毛利/薪酬；
 * - 工具结果带 _uiAction（白名单 type），供前端渲染固定组件；
 * - 失败如实抛出，不把拒绝包装成成功。
 */
import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { Type } from "@earendil-works/pi-ai";
import type { AgentRole } from "@restaurant/shared";
import { buildConsumerMenu } from "../consumer/consumer.service.js";
import { requireGuestContext } from "../consumer/consumer.auth.js";
import { getSalesReport } from "../report/report.service.js";
import { listStoreGoods } from "../store/store.service.js";
import { getContext } from "../../core/context/als.js";

/** 工具执行上下文：身份由服务端注入，工具闭包捕获，Agent/模型不可见 */
export interface AgentToolContext {
  role: AgentRole;
  /** 顾客为令牌绑定门店；员工为归属门店（可能为空，总部角色跨店） */
  storeId?: string;
}

const ok = (text: string, details: Record<string, unknown> = {}): AgentToolResult<Record<string, unknown>> => ({
  content: [{ type: "text", text }],
  details,
});

// ---------- 顾客工具 ----------

/** 查询当前门店菜单：门店来自 guest 令牌，客户端不可传 storeId 越店 */
function searchStoreMenuTool(): AgentTool {
  const Params = Type.Object({
    keyword: Type.Optional(Type.String({ description: "按菜名关键词筛选，可选" })),
  });
  return {
    name: "search_store_menu",
    label: "查询门店菜单",
    description: "查询当前门店当前营业时段可售的菜品、价格与规格。按菜名关键词筛选时传 keyword。只返回对顾客公开的信息。",
    parameters: Params,
    executionMode: "sequential",
    async execute(_id, params: unknown): Promise<AgentToolResult<Record<string, unknown>>> {
      const { keyword } = params as { keyword?: string };
      // 强制单店：只认令牌绑定门店，忽略任何客户端传入的 storeId
      const guest = requireGuestContext();
      const menu = await buildConsumerMenu(guest.storeId);
      const items = keyword
        ? menu.items.filter((i) => i.name.includes(keyword))
        : menu.items;
      const cards = items.map((i) => ({
        storeGoodsId: i.storeGoodsId,
        name: i.name,
        price: i.price,
        unit: i.unit,
        description: i.description,
        imageUrl: i.imageUrl,
        soldOut: i.soldOut,
        pricingType: i.pricingType,
      }));
      return ok(
        JSON.stringify({ storeName: menu.storeName, count: cards.length, items: cards }),
        {
          _uiAction: {
            type: "showDishCards",
            payload: { storeName: menu.storeName, items: cards },
          },
        },
      );
    },
  };
}

// ---------- 门店员工工具 ----------

/** 本店销售概览：数据范围由 getSalesReport 内的 resolveStoreScope 保证 */
function getStoreSalesTool(): AgentTool {
  const Params = Type.Object({
    startDate: Type.String({ description: "开始日期 YYYY-MM-DD" }),
    endDate: Type.String({ description: "结束日期 YYYY-MM-DD" }),
  });
  return {
    name: "get_store_sales",
    label: "查询门店销售",
    description: "查询授权门店在指定日期区间的销售额、订单数、净销售额。仅返回当前岗位有权访问的门店数据。",
    parameters: Params,
    executionMode: "sequential",
    async execute(_id, params: unknown): Promise<AgentToolResult<Record<string, unknown>>> {
      const ctx = getContext();
      const { startDate, endDate } = params as { startDate: string; endDate: string };
      // storeId 不传 → getSalesReport 用 resolveStoreScope 全量授权范围；员工天然限本店/组织子树
      const report = await getSalesReport({ startDate, endDate });
      return ok(
        JSON.stringify({
          range: report.range,
          summary: report.summary,
          stores: report.byStore.map((s) => ({
            storeId: s.storeId,
            storeName: s.storeName,
            totalAmount: s.totalAmount,
            netAmount: s.netAmount,
          })),
        }),
        {
          _uiAction: {
            type: "showMetricCards",
            payload: {
              metrics: [
                { label: "销售额", value: report.summary.totalAmount },
                { label: "净销售额", value: report.summary.netAmount },
                { label: "订单数", value: report.summary.orderCount },
              ],
              scope: ctx.identityType,
            },
          },
        },
      );
    },
  };
}

/** 本店在售菜品（员工视角，含沽空状态） */
function listStoreDishesTool(): AgentTool {
  const Params = Type.Object({});
  return {
    name: "list_store_dishes",
    label: "查询在售菜品",
    description: "查询当前门店的在售菜品、价格与沽空状态，用于回答菜品与库存可售问题。",
    parameters: Params,
    executionMode: "sequential",
    async execute(_id): Promise<AgentToolResult<Record<string, unknown>>> {
      const ctx = getContext();
      if (!ctx.storeId) throw new Error("当前账号未绑定门店");
      const result = await listStoreGoods(ctx.storeId, { page: 1, pageSize: 50 });
      const dishes = result.list.map((g) => ({
        id: g.id,
        name: g.goods?.name ?? "",
        price: g.price,
        status: g.status,
      }));
      return ok(JSON.stringify({ total: result.total, dishes }), {
        _uiAction: { type: "showDishCards", payload: { items: dishes } },
      });
    },
  };
}

// ---------- 财务 / 超管工具 ----------

/** 跨店销售对比：财务/超管可用，数据范围由 resolveStoreScope 决定 */
function getStoreComparisonTool(): AgentTool {
  const Params = Type.Object({
    startDate: Type.String({ description: "开始日期 YYYY-MM-DD" }),
    endDate: Type.String({ description: "结束日期 YYYY-MM-DD" }),
  });
  return {
    name: "get_store_comparison",
    label: "门店销售对比",
    description: "按门店对比指定区间的销售额与净销售额，用于经营分析。仅返回授权范围内的门店。",
    parameters: Params,
    executionMode: "sequential",
    async execute(_id, params: unknown): Promise<AgentToolResult<Record<string, unknown>>> {
      const { startDate, endDate } = params as { startDate: string; endDate: string };
      const report = await getSalesReport({ startDate, endDate });
      const stores = report.byStore.map((s) => ({
        storeId: s.storeId,
        storeName: s.storeName,
        totalAmount: s.totalAmount,
        netAmount: s.netAmount,
        orderCount: s.orderCount,
      }));
      return ok(JSON.stringify({ range: report.range, stores }), {
        _uiAction: { type: "showStoreComparison", payload: { stores } },
      });
    },
  };
}

/** 销售趋势（超管/财务），复用报表口径，按粒度聚合交由报表 service */
function getSalesTrendTool(): AgentTool {
  const Params = Type.Object({
    startDate: Type.String({ description: "开始日期 YYYY-MM-DD" }),
    endDate: Type.String({ description: "结束日期 YYYY-MM-DD" }),
    granularity: Type.Optional(
      Type.Union([Type.Literal("DAY"), Type.Literal("MONTH"), Type.Literal("YEAR")], {
        description: "时间粒度，默认按区间自动选择",
      }),
    ),
  });
  return {
    name: "get_sales_trend",
    label: "查询销售趋势",
    description: "查询授权范围门店的销售额趋势，用于经营分析。口径与后台销售报表一致。",
    parameters: Params,
    executionMode: "sequential",
    async execute(_id, params: unknown): Promise<AgentToolResult<Record<string, unknown>>> {
      const { startDate, endDate, granularity } = params as {
        startDate: string;
        endDate: string;
        granularity?: "DAY" | "MONTH" | "YEAR";
      };
      const report = await getSalesReport({ startDate, endDate, granularity });
      const trend = report.trend.map((p) => ({
        label: p.label,
        totalAmount: p.totalAmount,
        orderCount: p.orderCount,
      }));
      return ok(JSON.stringify({ granularity: report.granularity, trend }), {
        _uiAction: { type: "showTrendChart", payload: { points: trend } },
      });
    },
  };
}

/** 按角色生成工具集——这是"能力由角色决定"的落点 */
export function createToolsForRole(role: AgentRole): AgentTool[] {
  switch (role) {
    case "customer":
      return [searchStoreMenuTool()];
    case "staff":
      return [listStoreDishesTool(), getStoreSalesTool()];
    case "finance":
      return [getStoreComparisonTool(), getSalesTrendTool()];
    case "super_admin":
      return [getStoreComparisonTool(), getSalesTrendTool(), getStoreSalesTool()];
    default:
      // TS 穷尽守卫：未知角色不返回任何工具（fail-close，由 service 层进一步拒绝）
      return [];
  }
}
