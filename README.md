# 餐饮管理系统 · 单仓（Monorepo）

技术栈：TypeScript / Node 全栈，pnpm workspace + Turborepo，Express 5 + Drizzle/PostgreSQL，设计依据见项目资产《餐饮管理系统架构设计 v4.6》等文档。

## 结构

```
apps/
  api/              后端服务（Express 5，模块竖切：route/controller/service/repo/schema/index）
  web-management/   管理后台 + KDS（Vue3 + Vite + Pinia + TanStack Query + Axios，按业务域分模块）
  desktop/          收银端（Electron，占位）
  miniapp/          顾客端小程序（Taro，占位）
  mobile/           门店 App（RN，占位）
packages/
  shared/           跨端共享唯一事实源：constants（API 版本/成功码/错误码/角色/业务常量）、types（ApiResponse/PageData/PageQuery）、schemas（Zod：响应信封/分页/登录/下单）
  api-client/       前端 API 客户端（占位）
  ui/               跨端 UI 组件（shadcn-vue，Web/桌面端共用，占位）
  agent/            AI Agent 相关（占位）
```

### 共享工程配置（四端继承，不各配一套，见《客户端工程规范》§2）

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
| `pnpm run build` | 全仓构建（turbo，产物 dist/） |
| `pnpm run typecheck` | 全仓类型检查 |
| `pnpm run test` | 全仓测试 |
| `pnpm run lint` / `format` | ESLint / Prettier |
| `pnpm run dev` | 本地开发 |

## 关键约定

- 统一响应结构 `{ code, data, message }`：成功 `data` 有值、`message` 为空；失败 `data` 为空、`message` 承载可读错误（含字段级校验错误），不设 details。
- 业务码与 HTTP 状态码分离：如参数校验失败 HTTP 400、业务码 `40001`。
- 鉴权前中间件顺序：helmet/CORS → 限流 → 健康检查（liveness 不查依赖）→ requestContext(ALS) → json → routes → 404 → 错误中间件（最后）。
- 跨模块只走 `xxx.index.ts` 门面；route 只做映射；controller 不写 try-catch。
- 统一响应与错误码以 `packages/shared` 为唯一口径（`SUCCESS_CODE`、`ERROR_CODES`、`ApiResponse<T>`），前后端引用同一份，不各自定义数字。
- 登录令牌模型：access token 走 `Authorization: Bearer`（前端仅内存持有）；refresh token 由后端经 **HttpOnly Cookie** 下发（`rm_refresh_token`，`Path=/api/v1/auth`，SameSite=Lax，生产 Secure），不出现在响应体；后端封装在 `apps/api/src/core/auth/refresh-token.cookie.ts`。
