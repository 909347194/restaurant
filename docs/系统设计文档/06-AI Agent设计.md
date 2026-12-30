# 餐饮管理系统 · AI Agent 设计

## 1. 当前实现概览

Agent 后端位于 `apps/api/src/modules/agent`，基于 `@earendil-works/pi-agent-core`、`@earendil-works/pi-ai` 实现；`packages/agent` 当前只保留共享入口占位。Agent 已具备对话、SSE 流式输出、角色工具集、顾客会话落库与内部人员内存会话能力；当前没有前端聊天页面入口。

## 2. 身份与角色

角色由服务端从 ALS 中的登录身份推导，客户端不能指定：

| 角色 | 来源身份 | 工具集 | 会话存储 |
| --- | --- | --- | --- |
| `customer` 顾客助手 | 顾客令牌（绑定单店） | `search_store_menu` | 落库（`agent_conversations` / `agent_messages`），按 `guestId` 归属 |
| `staff` 门店岗位助手 | 任意非总部角色员工 | `list_store_dishes`、`get_store_sales` | 仅内存，不落库 |
| `finance` 财务助手 | 财务角色 | `get_store_comparison`、`get_sales_trend` | 仅内存，不落库 |
| `super_admin` 经营分析助手 | 超管角色 | `get_store_comparison`、`get_sales_trend`、`get_store_sales` | 仅内存，不落库 |

- 角色优先级：顾客 → `customer`；员工侧 超管 > 财务 > 其他员工；无可用角色时返回 403。
- 系统提示词由固定准则 + 角色提示词 + 当前工具清单动态生成，能力清单与实际注入工具同源；约束包括只依据工具返回数据、不越店越权、不编造价格/指标、不下单不写操作、提成本/薪酬等敏感话题拒绝。
- 工具内部调用现有 service 并以 `resolveStoreScope` / 顾客上下文做最终数据范围校验，权限边界不依赖模型或提示词。

## 3. 工具

| 工具 | 可用角色 | 作用 |
| --- | --- | --- |
| `search_store_menu` | customer | 查询当前门店在售菜品、价格、规格与描述，支持按菜名关键词筛选 |
| `list_store_dishes` | staff | 查询本店在售菜品、价格与沽清状态 |
| `get_store_sales` | staff、super_admin | 查询授权门店指定日期区间的销售额、净销售额、订单数 |
| `get_store_comparison` | finance、super_admin | 按门店对比指定区间的销售额与净销售额 |
| `get_sales_trend` | finance、super_admin | 查询授权门店指定区间的销售趋势（按日/区间自动粒度） |

- 回归查询类工具可在结果中附带白名单 UI Action（`showDishCards` / `showDishDetail` / `showCombo` / `showMetricCards` / `showTrendChart` / `showStoreComparison`），前端如接入只渲染固定组件。
- 工具不提供任何写操作。

## 4. 接口

API 前缀 `/api/v1/agent`：

- 顾客入口（`authenticateGuest`，令牌绑定单店）：
  - `POST /agent/guest/chat`：普通 JSON 对话；
  - `POST /agent/guest/stream`：SSE 流式对话；
  - `GET /agent/guest/sessions`：会话列表；
  - `GET /agent/guest/sessions/:id`：会话详情；
  - `GET /agent/guest/role`：当前角色信息。
- 内部人员入口（`authenticate` + `requirePasswordChanged`）：
  - `POST /agent/chat`、`POST /agent/stream`、`GET /agent/role`；对话不落库。

SSE 事件类型：`text_delta`、`tool_call`、`tool_result`、`ui_action`、`done`、`error`。

## 5. 上下文与并发

- 上下文默认窗口 20 条消息（`windowSize`），内部人员内存保留 20 条，内存会话 LRU 上限 100（`MAX_SESSIONS`）。
- 顾客会话从数据库加载最近窗口消息，本轮消息与工具结果落库（剥离工具大 details，仅保留必要的 UI Action）；内部人员使用内存 `Agent` 实例并在每轮裁剪。
- 同一会话内通过 `SessionRegistry` 串行化请求，避免并发写乱序。
- 模型/流/Agent 工厂支持测试注入 fake，测试不调用真实模型。

## 6. 模型配置

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `AI_MODEL_PROVIDER` | `deepseek` | 模型提供方，经 pi-ai `getModel` 获取模型 |
| `AI_MODEL_NAME` | `deepseek-v4-flash` | 模型名；非法 provider/model 组合会明确报错 |
| `AI_MODEL_API_KEY` | 空 | 模型密钥；生产环境启动强校验非空，不落库不进日志 |

## 7. 数据表

- `agent_conversations`：顾客会话元数据（角色、门店、访客/账号归属、状态 `ACTIVE/ARCHIVED`、更新时间等）。
- `agent_messages`：会话消息（角色 `user/assistant/toolResult`、正文/内容、创建时间），外键级联删除。

## 8. 当前边界

- 仅只读查询与信息回答，不执行下单、退款、改价等写操作。
- 无前端对话页面；UIS Action 仅定义协议与下发能力。
- 不提供主动营销推送、跨会话记忆或员工会话持久化。
- 提示词与工具集按角色静态配置；新增角色或工具需同时更新 `packages/shared` 常量、角色配置、工具与测试。
