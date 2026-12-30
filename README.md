# 餐饮管理系统 · 单仓（Monorepo）

面向正餐堂食与门店连锁运营的全端餐饮管理系统。技术栈：TypeScript / Node 全栈，pnpm workspace + Turborepo，Express 5 + Drizzle + PostgreSQL（PostGIS / pgvector）+ Redis + Socket.IO + BullMQ。

系统当前设计与实现基线见 [`docs/系统设计文档/`](docs/系统设计文档/)；项目现状与能力总览见 [`docs/项目现状总览.md`](docs/项目现状总览.md)。

## 仓库结构

```
apps/
  api/               后端服务（Express 5，模块竖切：route / controller / service / repo / schema / index）
  web-management/    管理后台 + KDS（Vue3 + Vite + Pinia + TanStack Query + Axios，按业务域分模块）
  desktop-cashier/   收银端（Electron + Vue3：前厅操作台 + 店长/厨师长工作台 + 门店打印桥 + 后厨第二屏）
  web-consumer/      顾客点单 H5（Vue3 + Vite，公开入口 /scan、/entry、/contact 等）
  miniapp-consumer/  顾客端小程序（Taro + React + TypeScript，微信首发，预留支付宝/抖音构建；与 H5 共用 consumer-core）
  mobile-app/        员工移动端（React Native + Expo SDK 58，expo-router + NativeWind + RN Reusables）
packages/
  shared/            跨端共享唯一事实源：常量、权限与角色、业务 schema（Zod）、KDS 纯函数、Socket 事件契约
  consumer-core/     顾客点单领域核心（API / 领域 / Query key / 实时失效 / 聊天与门店咨询，纯 TS，H5 与小程序共用）
  kds/               后厨展示共享包（管理端、收银台第二屏、App 内嵌 WebView 共用）
  api-client/        API 客户端占位（当前各端直接引用 shared 的 schema 与类型）
  ui/                跨端 Vue UI 基础组件（shadcn-vue，管理端与桌面端共用）
  ui-react/          跨端 React UI 基础组件（shadcn/taro-shadcn，小程序使用）
  agent/             Agent 共享入口占位（Agent 运行时在后端 agent 模块）
docs/
  README.md              文档索引
  项目现状总览.md          当前系统能力、边界与质量现状
  开发环境搭建.md          本地环境、启动、构建与测试
  开发演示数据.md          本地演示数据与演示账号
  系统设计文档/            架构、业务领域、组织权限、工程规范、AI Agent 及各端设计
  ops/                   部署与备份恢复、顾客接待运维、App 真机测试与 ADB 自动化
  采购/                  打印设备采购与验收清单
```

后端模块（`apps/api/src/modules/`）：

- 组织与权限：`auth`、`employee`、`employee-group`、`rbac`、`store`（组织树/门店/菜品/桌台/顾客端配置）、`operation-log`；
- 点餐与履约：`consumer`（扫码/菜单/购物车/下单/顾客会话/顾客聊天与咨询入口）、`order`（下单/收款/退菜/售后调整）、`session`（桌台会话）、`kds`（大屏配置与 App 内嵌换票）、`print`（打印设备/模板/分厨路由/任务）、`cash-shift`（交班）；
- 顾客沟通：`guest-chat`（桌台聊天 + 门店咨询共用 Redis 存储与推送）、`store-inquiry`（未扫码联系门店咨询）、`chat`（门店群聊）、`notification`（站内通知/设备推送）；
- 经营与财务：`settlement`（日结锁定/反结）、`dish`（菜品档案与门店经营信息）、`stock`（库存/采购/盘点）、`finance`（薪资核算）、`payroll`（本人工资条）、`report`（销售/资金/成本/经营总览/时段分布/风控提醒）、`expense`（期间费用）、`payable`（供应商与应付账款）、`target`（门店月度目标）、`announcement`、`schedule`（排班/休息）、`attendance`（考勤与打卡）；
- 智能助手：`agent`（顾客与员工/财务/超管对话、SSE 流式输出、会话落库与角色工具集）。

接口前缀：业务接口 `/api/v1/*`；门店接口挂 `/api/v1/store/*`；桌台会话 `/api/v1/table-sessions/*`；交班 `/api/v1/cash-shifts/*`；健康检查 `/health/live` 与 `/health/ready`。

### 共享工程配置（各端继承，不各配一套）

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
| `pnpm run build` | 全仓构建（turbo，产物 dist/；不含移动端，移动端单独跑） |
| `pnpm run typecheck` | 全仓类型检查（含移动端 `tsc --noEmit`） |
| `pnpm run test` | 全仓测试（后端集成测试需要 PostgreSQL 与 Redis） |
| `pnpm run lint` / `format` | ESLint / Prettier（lint 含移动端） |
| `pnpm run dev` | 本地开发（不含移动端，Expo dev server 需单独起） |

移动端单独命令（`cd apps/mobile-app`，不进根 turbo 流水线）：`pnpm start`（Expo dev server）、`pnpm typecheck`、`pnpm lint`、`pnpm build`（`expo export` 双端验证 bundle）、`pnpm eas:dev|preview|prod`（EAS 出包）。

顾客端小程序（单独构建，微信首发）：`pnpm --filter @restaurant/miniapp-consumer dev:weapp`、`build:weapp`、`build:alipay`、`build:tt`、`typecheck`、`lint`。

## 关键约定

- 统一响应结构 `{ code, data, message }`：成功 `data` 有值、`message` 为空；失败 `data` 为空、`message` 承载可读错误（含字段级校验错误），不设 details。业务码与 HTTP 状态码分离（如参数校验失败 HTTP 400、业务码 `40001`）。
- 鉴权前中间件顺序：helmet/CORS → 限流 → 健康检查（liveness 不查依赖）→ requestContext(ALS) → json → routes → 404 → 错误中间件（最后）。
- 跨模块只走 `xxx.index.ts` 门面；route 只做映射；controller 不写 try-catch。统一响应与错误码以 `packages/shared` 为唯一口径（`SUCCESS_CODE`、`ERROR_CODES`、`ApiResponse<T>`）。
- 登录令牌模型：access token 走 `Authorization: Bearer`（前端仅内存持有）；refresh token 由后端经 **HttpOnly Cookie** 下发（`rm_refresh_token`，`Path=/api/v1/auth`，SameSite=Lax，生产 Secure），不出现在响应体；桌面端主进程通过响应头捕获并加密保管。refresh token 按会话家族轮换，重放吊销整个家族。
- 账户与员工档案：登录用工号（11 位数字，系统按 `employee_no_seq` 序列生成、唯一、不可改）+ 密码；手机号唯一；状态 `ACTIVE / DISABLED / CANCELLED`（注销为终态）；停用/注销/重置密码递增 `token_version`，旧 access/refresh 立即失效；新建账户默认 `mustChangePassword=true`。强制改密前后端双拦（后端返回 `403 / 40301`）。
- 登录防爆破：登录接口单独限流（IP + 工号摘要，15 分钟窗口，默认 10 次，`LOGIN_RATE_LIMIT_MAX` 可配），Redis 共享计数；命中返回 `429 / 42900`。
- 错误提示统一出口：请求层业务错误 → `reportApiError` → 全局 Sonner toast；确认操作用 reka-ui AlertDialog，不用原生 confirm。
- 组织与门店（组织树）：`org_units` 邻接表 + `org_closure` 闭包表；总部是唯一 `HQ` 根节点，不占门店名额、不参与经营统计。数据范围 = 员工所属节点的子树（超管全量可写、财务全量只读/按白名单、门店职能限本店、总部其他职能空集合拒绝）。
- 角色与权限：7 个内置角色（5 个门店职能 + 2 个总部职能）；权限码、角色继承与默认授权由 `packages/shared` 统一声明，数据库 RBAC 配置由迁移与 seed 同步，集成测试断言数据库与 shared 默认授权逐行相等。支持账号级权限例外 `(角色基线 ∪ grants) − revokes`。
- 菜品三层：品牌菜品库（全局，指导价 + `[minPrice,maxPrice]`）→ 门店菜品（在售状态）→ 门店售价（超管可改范围、门店只能在范围内改价；service 校验 + DB 触发器双保险）。顾客菜单统一由 `buildConsumerMenu` 读模型生成。
- 收银端 desktop：Electron 主进程常驻打印桥（员工 JWT 握手、`print:client:register` 重连补发、`print:task:dispatch` / `print:task:ack`、本机 taskNo 去重、`FAILED_BEFORE_PRINT` / `UNKNOWN_AFTER_SEND` 语义、模板渲染与 GB18030 出纸），底层 `retail-print-kit` 经 `PrintDriver` 接口隔离；主进程持有 refresh token 单飞续期。桌台档案/会话/交班接口由后端统一提供，管理端与桌面端共用同一份数据。

## 本地环境（开发）

依赖：Node ≥ 22、pnpm 12.16.1、PostgreSQL（启用 `postgis`、`vector` 扩展，建议 14+）、Redis 6+。详见 [`docs/开发环境搭建.md`](docs/开发环境搭建.md)。

```bash
# 数据库（首次；也可用仓库自带 docker compose up -d 或 scripts/dev/setup-postgres.sh）
createdb -h 127.0.0.1 -U restaurant restaurant
createdb -h 127.0.0.1 -U restaurant restaurant_test   # 集成测试库
pnpm --filter @restaurant/api db:migrate               # 迁移（DATABASE_URL 可覆盖）
pnpm --filter @restaurant/api db:seed                  # 总部根节点 + 初始超级管理员 + RBAC 默认授权
# 初始超管：工号 10000000001，密码取 SUPER_ADMIN_PASSWORD（默认 Admin@123456，首登强制改密）
```

环境变量（`.env` 或进程环境，见 `apps/api/src/core/config/env.ts`）主要包括：`DATABASE_URL`、`REDIS_URL`、`JWT_SECRET`、`QR_TOKEN_SECRET`、`GUEST_JWT_SECRET`、`CUSTOMER_MEMBER_JWT_SECRET`、`FIELD_ENCRYPTION_KEY`（工资卡号 AES-256-GCM，32 字节 hex）、`STORE_CHAT_MEDIA_SIGN_SECRET`、`AI_MODEL_PROVIDER` / `AI_MODEL_NAME` / `AI_MODEL_API_KEY`、`ACCESS_TOKEN_TTL_SECONDS`、`SUPER_ADMIN_PASSWORD`、`CORS_ORIGINS`、`CONSUMER_APP_BASE_URL`、`TRUST_PROXY_HOPS`、`LOGIN_RATE_LIMIT_MAX` / `LOGIN_RATE_LIMIT_ENABLED`、`DB_POOL_MAX` / `DB_*_TIMEOUT_MS`、`MEDIA_STORAGE_DRIVER`（`local` / `s3`）及 S3 配置、顾客聊天与门店咨询配额/限流配置、`WECHAT_MINI_APPID` / `WECHAT_MINI_SECRET`、`EXPO_PUSH_ENABLED` / `EXPO_PUSH_ACCESS_TOKEN`。生产环境启动时强校验关键密钥与 `AI_MODEL_API_KEY` 非默认值。

Web 端构建期变量：`VITE_MAP_TILE_URL`（WGS84/WebMercator 底图）、`VITE_CONSUMER_APP_URL`（管理端展示顾客点单页/桌码基地址）；桌面端 `VITE_API_BASE_URL`、`UPDATE_FEED_URL`；移动端 `APP_VARIANT` 与 `EXPO_PUBLIC_API_URL` / `EXPO_PUBLIC_SOCKET_URL` / `EXPO_PUBLIC_CONSUMER_APP_URL` / `EXPO_PUBLIC_MANAGEMENT_APP_URL`。

## 文档

文档总索引见 [`docs/README.md`](docs/README.md)。文档只描述当前代码库的真实状态与边界。
