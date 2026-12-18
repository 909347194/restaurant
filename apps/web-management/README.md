# web-management · 管理后台 + 后厨大屏（KDS）

按《客户端工程规范 v1.1》§3、§7 搭建的 Vue3 管理后台，定位：总部与店长的管理界面 + 后厨大屏。

## 技术栈

Vue3 + Vite + Vue Router 4（history）+ Pinia + TanStack Query + TanStack Table + Axios + Vee-Validate + Zod + Tailwind v4 + shadcn-vue 体系（reka-ui / cva / clsx / tailwind-merge / lucide-vue-next）。

## 目录组织（按业务域竖切）

```
src/
├─ api/                  跨域公共：http.ts（Axios 统一请求层）、session.ts（内存 access token）
├─ shared/               公共：utils/cn、feedback/api-error（统一错误提示出口）
├─ router/               静态路由表（单一事实源，菜单由此派生）+ 守卫
├─ layouts/              AdminLayout（侧边菜单）/ KdsLayout（全屏深色）
├─ types/                RouteMeta 等全局类型声明
├─ styles/               Tailwind + 设计令牌
└─ modules/              业务域，每个域自包含 api/ stores/ views/ components/ composables/
   ├─ auth/              登录（工号+密码）、身份、强制改密、403
   ├─ employee/          员工管理（仅超管）：建档/档案编辑/停用/启用/注销/重置密码
   ├─ dashboard/         首页概览
   └─ kds/               后厨大屏（/kds 独立布局路由区）
```

后续业务域按同样形状新增目录即可，规则：

- **不按 views/stores/components 平摊**；页面、组件、接口、composable 放各自业务域目录内。
- **跨业务域才抽公共**：`src/shared`、`src/api`；跨端共享进 `packages/*`。
- 新模块接入 = 新建 `modules/<domain>/` + 在 `router/routes.ts` 登记路由（带 `meta.title/roles/hidden/keepAlive`）。

规划中的业务域（对应后端模块，先后端契约稳定再开页面）：`system`（组织架构/员工/角色权限）、`store`（门店）、`menu`（菜单/菜品/套餐）、`order`（订单/桌台/桌会话）、`inventory`（库存）、`report`（报表）。

## 关键约定

| 约定 | 落点 |
| --- | --- |
| 统一响应 `{ code, data, message }` 拆包：成功取 `data`，失败 `data` 为空、`message` 直接提示用户 | `src/api/http.ts`（信封类型、业务码来自 `@restaurant/shared`） |
| Bearer 注入 → 401 唤醒续期并重试一次（并发 401 单飞刷新，登录/刷新/登出接口不触发续期） | `src/api/http.ts` |
| **令牌模型**：access token 仅内存（刷新页面即丢）；refresh token 由后端经 **HttpOnly Cookie** 下发，JS 不读不存，仅随 `/api/v1/auth` 自动携带（`withCredentials`） | `src/api/session.ts`、`src/api/http.ts` |
| 首屏/刷新后静默恢复会话：`/auth/refresh`（Cookie）→ 新 access token → `/auth/me` | `src/modules/auth/stores/auth.store.ts`、`router/guard.ts` |
| 错误码分支用 `ApiError.code`（常量来自 `ERROR_CODES`）；业务错误统一提示出口 | `src/shared/feedback/api-error.ts` |
| 菜单由路由表过滤派生（`meta.roles/title/hidden`），不单独维护菜单配置 | `router/routes.ts` + `layouts/AdminLayout.vue` |
| 未登录跳 `/login?redirect=…` 登录后回跳；无权限跳 `/403` | `router/guard.ts` |
| 客户端状态（身份）Pinia，服务端数据 TanStack Query | `modules/auth/stores/auth.store.ts`、`main.ts` |
| 表单校验 Vee-Validate + Zod，规则直接复用 `@restaurant/shared` 的 schema（如 `loginSchema`） | `modules/auth/views/LoginView.vue` |
| 环境变量 `VITE_*` 前缀 | `import.meta.env` |
| history 模式部署需 Nginx `try_files $uri $uri/ /index.html` | `router/index.ts` 注释 |

## 命令

- `pnpm --filter @restaurant/web-management dev` 本地开发（5173，`/api` 代理到 3000）
- `pnpm --filter @restaurant/web-management build` 类型检查 + 构建
- `pnpm --filter @restaurant/web-management lint` / `typecheck`
