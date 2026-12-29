# 餐饮管理系统 · 单仓（Monorepo）

技术栈：TypeScript / Node 全栈，pnpm workspace + Turborepo，Express 5 + Drizzle/PostgreSQL，设计依据见项目资产《餐饮管理系统架构设计》（`docs/系统设计文档/01-餐饮管理系统架构设计.md`，v5.6）等文档。

## 结构

```
apps/
  api/              后端服务（Express 5，模块竖切：route/controller/service/repo/schema/index）
  web-management/   管理后台 + KDS（Vue3 + Vite + Pinia + TanStack Query + Axios，按业务域分模块）
  desktop-cashier/  收银端（Electron + Vue3：前厅操作台 + 门店打印桥）
  web-consumer/     顾客点单 H5（Vue3 + Vite，公开入口 /scan 与门店列表/联系门店；移动端「点单模式」以 WebView 承载它）
  miniapp-consumer/ 顾客端小程序（Taro + React + TypeScript，微信首发，预留支付宝/抖音构建；与 web-consumer 共用 consumer-core）
  mobile-app/       员工移动端（React Native + Expo SDK 58，expo-router + NativeWind + RN Reusables，EAS 分发）
packages/
  shared/           跨端共享唯一事实源：constants（API 版本/成功码/错误码/角色/业务常量）、types（ApiResponse/PageData/PageQuery）、schemas（Zod：响应信封/分页/登录/下单/咨询等）
  consumer-core/    顾客点单领域核心（API/领域/Query key/实时失效/聊天与联系门店，纯 TS，web-consumer 与 miniapp-consumer 共用）
  kds/              后厨展示共享包（web-management 只读查看 + desktop-cashier 第二屏共用）
  api-client/       前端 API 客户端（占位，待 OpenAPI 生成）
  ui/               跨端 UI 基础组件（shadcn-vue，Web 管理端 / 桌面收银台共用）
  ui-react/         跨端 React UI 基础组件（shadcn/taro-shadcn，miniapp-consumer 使用）
  agent/            AI Agent 相关（占位）
docs/
  design/           设计/方案文档（按日期 YYYY-MM-DD-主题.md 命名，含方案、审查反思、待办梳理）
  devlog/           开发记录（按日期 YYYY-MM-DD.md 累积：决策 / 已做 / 遗留）
  ops/              上线运维、部署与备份恢复手册
  系统设计文档/      项目资产中的系统设计定稿（架构 / 业务领域 / 组织权限 / 前后端规范 / AI Agent）+ images/ 配图
```

后端模块（apps/api/src/modules/）：
- 组织与权限：`auth`（鉴权/令牌）、`employee`（员工档案）、`employee-group`（员工分组）、`rbac`（角色权限）、`store`（组织树/门店/菜品/桌台档案 + scope）、`operation-log`（操作日志）；
- 点餐与履约：`consumer`（顾客扫码/菜单/购物车/下单/公开门店）、`order`（下单/收款/售后调整）、`session`（桌台会话）、`kds`（后厨大屏）、`print`（打印任务与设备）、`cash-shift`（交班记录）；
- 顾客沟通：`guest-chat`（桌台聊天 + 推送）、`store-inquiry`（联系门店售前咨询）、`chat`（门店群聊）、`notification`（站内通知/设备推送）；
- 经营与财务：`settlement`（日结锁定/对账）、`dish`（菜品档案）、`stock`（库存成本）、`finance`（薪资）、`payroll`（工资条）、`report`（销售/净额/资金/成本）、`expense`（费用）、`payable`（供应商应付）、`target`（目标）、`announcement`（公告）、`schedule`（排班/休息）、`attendance`（考勤与打卡）。
门店接口挂 `/api/v1/store/*`，桌台会话 `/api/v1/table-sessions/*`，交班 `/api/v1/cash-shifts/*`。

### 共享工程配置（各端继承，不各配一套，见《客户端工程规范》§2）

| 文件 | 用途 |
| --- | --- |
| `tsconfig.base.json` | 后端/Node 系 TS 基线（ES2022、NodeNext、严格模式） |
| `tsconfig.base.dom.json` | 客户端 TS 基线（Vue/Web，DOM lib、严格模式，继承 @vue/tsconfig） |
| `eslint.config.js` | 四端共享 ESLint flat config（TS + Vue） |
| `prettier.config.js` | 共享格式化配置 |

## 常用命令（根目录执行）

| 命令 | 说明 |
| --- | --- |
| `pnpm install` | 安装依赖 |
| `pnpm run build` | 全仓构建（turbo，产物 dist/；**不含移动端**，移动端单独跑） |
| `pnpm run typecheck` | 全仓类型检查（含移动端 `tsc --noEmit`） |
| `pnpm run test` | 全仓测试 |
| `pnpm run lint` / `format` | ESLint / Prettier（lint 含移动端） |
| `pnpm run dev` | 本地开发（不含移动端，Expo dev server 需单独起） |

移动端单独的命令（`cd apps/mobile-app`，不进根 turbo 流水线）：`pnpm start`（Expo dev server）、`pnpm typecheck`、`pnpm lint`、`pnpm build`（`expo export` 双端验证 bundle）、`pnpm eas:dev|preview|prod`（EAS 出包）。移动端是原生工程（Metro + EAS），不纳入根 `build` / `dev`：`build` 是全仓 Web/Node 产物构建，`dev` 是常驻服务；但 `typecheck` / `lint` 仍覆盖移动端。

顾客端小程序（单独构建，微信首发）：`pnpm --filter @restaurant/miniapp-consumer dev:weapp`（开发监听）、`build:weapp`（微信产物）、`build:alipay` / `build:tt`（预留平台构建）、`typecheck` / `lint`。

## 关键约定

- 统一响应结构 `{ code, data, message }`：成功 `data` 有值、`message` 为空；失败 `data` 为空、`message` 承载可读错误（含字段级校验错误），不设 details。
- 业务码与 HTTP 状态码分离：如参数校验失败 HTTP 400、业务码 `40001`。
- 鉴权前中间件顺序：helmet/CORS → 限流 → 健康检查（liveness 不查依赖）→ requestContext(ALS) → json → routes → 404 → 错误中间件（最后）。
- 跨模块只走 `xxx.index.ts` 门面；route 只做映射；controller 不写 try-catch。
- 统一响应与错误码以 `packages/shared` 为唯一口径（`SUCCESS_CODE`、`ERROR_CODES`、`ApiResponse<T>`），前后端引用同一份，不各自定义数字。
- 登录令牌模型：access token 走 `Authorization: Bearer`（前端仅内存持有）；refresh token 由后端经 **HttpOnly Cookie** 下发（`rm_refresh_token`，`Path=/api/v1/auth`，SameSite=Lax，生产 Secure），不出现在响应体；后端封装在 `apps/api/src/core/auth/refresh-token.cookie.ts`。
- 账户与员工档案：登录用工号（11 位数字，系统按 `employee_no_seq` 序列生成、唯一、不可改）+ 密码；手机号唯一；状态 `ACTIVE / DISABLED / CANCELLED`（注销为终态并记离职日期）；停用/注销/重置密码递增 `token_version`，旧 access/refresh 立即失效；新建账户默认 `mustChangePassword=true`。
- 强制改密前后端双拦：前端守卫跳改密页；后端 `requirePasswordChanged` 挂在业务路由，未改密账户调业务接口返回 `403 / 40301`（鉴权自身接口放行）。
- 登录防爆破：登录接口单独限流（IP + 工号摘要，15 分钟窗口，默认 10 次，`LOGIN_RATE_LIMIT_MAX` 可配），Redis 共享计数多实例一致；`LOGIN_RATE_LIMIT_ENABLED=false` 可显式关闭（压测/本地测试），命中返回 `429 / 42900` 统一结构；与全局限流叠加。
- refresh token 家族：同一会话家族由登录签发、刷新沿用；已吊销 token 被重放时吊销整个家族（含攻击者新 token），强制重新登录（迁移 `0002_refresh_token_family.sql`）。
- 错误提示统一出口：请求层业务错误 → `reportApiError` → 全局 Sonner toast；确认操作用 reka-ui AlertDialog，不用原生 confirm。
- 模块依赖方向：`auth` 依赖 `employee`（只读员工状态/改密），`employee` 不反向依赖 `auth`（中间件直连 `auth.middleware.ts`，避免 index 门面循环）。
- 组织与门店（方案 C 组织树）：`org_units` 邻接表 + `org_closure` 闭包表——配置时递归写闭包、请求时 O(1) 查子树；总部是唯一 `HQ` 根节点，不占门店名额、不参与经营统计。数据范围=员工所属节点的子树（超管全量可写、财务全量只读、门店职能限本店、总部其他职能空集合拒绝）。
- 菜品三层：品牌菜品库（全局，指导价 + `[minPrice,maxPrice]`）→ 门店菜品（在售状态）→ 门店售价（仅超管可改范围、门店只能在范围内改价；service 校验 + DB 触发器双保险）。详见 [2026-12-19 开发记录](docs/devlog/2026-12-19.md)。
- 收银端 desktop：Electron 主进程常驻**打印桥**（员工 JWT 握手、`print:client:register` 重连补发、`print:task:dispatch` / `print:task:ack`、本机 taskNo 去重、L2 前后失败语义、模板渲染与 GB18030 出纸），底层 `retail-print-kit` 经自研 `PrintDriver` 接口隔离；主进程持有 refresh token 单飞续期。渲染层 Vue3 收银台六个面（经营概况/桌图/点单/收款/交班/设置），复用 `packages/ui` 与 `packages/shared`（含 `POS_ACCESS` 收银台角色矩阵）。桌台档案/会话/交班接口由后端统一提供，管理端「桌台管理」「交班记录」共用同一份数据。详见 [apps/desktop-cashier/README.md](apps/desktop-cashier/README.md) 与 [收银端 desktop 设计](docs/design/2026-12-19-收银端desktop设计.md)。

## 开发记录

文档总索引见 [`docs/README.md`](docs/README.md)；按日期的过程记录见 [`docs/devlog/`](docs/devlog/)（如 [2026-12-19 反思清单处理](docs/devlog/2026-12-19.md)）。根目录只保留工程配置与本文档，过程性内容不往根目录堆。

## 本地环境（开发）

依赖：PostgreSQL 16（启用 `postgis`、`vector` 扩展）、Redis 7。

```bash
# 数据库（首次）
createdb -h 127.0.0.1 -U restaurant restaurant
createdb -h 127.0.0.1 -U restaurant restaurant_test   # 集成测试库
pnpm --filter @restaurant/api db:migrate               # 迁移（DATABASE_URL 可覆盖）
pnpm --filter @restaurant/api db:seed                  # 总部根节点 + 初始超级管理员
# 初始超管：工号 10000000001，密码取 SUPER_ADMIN_PASSWORD（默认 Admin@123456，首登强制改密）
# 总部：org_units 中 code=HQ 的唯一根节点，公司在此挂财务/营销职能，不占门店名额

# 开发
pnpm --filter @restaurant/api dev        # :3000
pnpm --filter @restaurant/web-management dev   # :5173，/api 代理到 3000
pnpm --filter @restaurant/desktop-cashier dev           # Electron 收银台（Vite :5174，/api 代理到 3000）
pnpm --filter @restaurant/desktop-cashier test          # 收银台纯逻辑单测（打印消费/找零/长短款）
pnpm --filter @restaurant/api test       # 集成测试（会清空 restaurant_test）
```

环境变量（`.env` 或进程环境，见 `apps/api/src/core/config/env.ts`）：`DATABASE_URL`、`REDIS_URL`、`JWT_SECRET`（生产必填非默认值）、`FIELD_ENCRYPTION_KEY`（工资卡号 AES-256-GCM 加密密钥，32 字节 hex，生产必填非默认值；后续由 KMS 注入）、`ACCESS_TOKEN_TTL_SECONDS`（默认 900）、`SUPER_ADMIN_PASSWORD`、`CORS_ORIGINS`（默认 `http://localhost:5173,http://localhost:5175`）、`CONSUMER_APP_BASE_URL`（顾客点单页根地址，桌码 `scanUrl` 的基地址；**必须与移动端 `EXPO_PUBLIC_CONSUMER_APP_URL` 同源**，默认 `http://localhost:5175`）、`QR_TOKEN_SECRET`、`GUEST_JWT_SECRET`、`CUSTOMER_MEMBER_JWT_SECRET`（顾客会员账号令牌密钥，独立于员工/游客密钥，生产必填非默认值）、`WECHAT_MINI_APPID` / `WECHAT_MINI_SECRET`（微信小程序登录 jscode2session，不入库；不配置时微信登录返回未开放、不影响游客点单）、`LOGIN_RATE_LIMIT_MAX`（登录防爆破阈值，默认 10）、`LOGIN_RATE_LIMIT_ENABLED`（默认 true）、`DB_POOL_MAX`（PG 连接池单实例上限，默认 10）、`DB_CONNECTION_TIMEOUT_MS`（默认 5000）、`DB_IDLE_TIMEOUT_MS`（默认 30000）、`DB_STATEMENT_TIMEOUT_MS`（默认 30000，0 为不限）、`TRUST_PROXY_HOPS`（反向代理跳数即 Express `trust proxy`，默认 1 = 前置一层 Nginx；直连暴露必须设 0，否则伪造 XFF 可绕过限流）、`VITE_*`（前端）、`EXPO_PUBLIC_*`（移动端，构建时内联：`EXPO_PUBLIC_API_URL` / `EXPO_PUBLIC_SOCKET_URL` / `EXPO_PUBLIC_CONSUMER_APP_URL` / `EXPO_PUBLIC_MANAGEMENT_APP_URL`）。注意：`EXPO_PUBLIC_MANAGEMENT_APP_URL` 是 App 门店「后厨」嵌入 Web KDS 的管理端地址（dev 默认 `http://localhost:5173`，preview / production 必填，且需与 App 同一个可访问网络）。
