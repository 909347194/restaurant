# web-management · 管理后台 + 后厨大屏（KDS）

总部与店长的管理界面，同时提供后厨大屏 `/kds` 与 App 内嵌免登录入口 `/kds/entry`。定位与功能说明见 [`docs/系统设计文档/10-Web管理端设计.md`](../../docs/系统设计文档/10-Web管理端设计.md) 与 [`12-KDS后厨大屏设计.md`](../../docs/系统设计文档/12-KDS后厨大屏设计.md)。

## 技术栈

Vue 3 + Vite + Vue Router 4（history）+ Pinia + TanStack Query + TanStack Table + Axios + Vee-Validate + Zod + Tailwind v4 + shadcn-vue（reka-ui / cva / clsx / tailwind-merge / lucide-vue-next）。

## 目录结构（按业务域竖切）

```
src/
├─ api/                  http.ts（Axios 信封/401 单飞续期/刷新）、session.ts（内存 access token）
├─ shared/               公共工具与错误提示出口（api-error）
├─ router/               路由表（菜单/权限单一事实源）+ 守卫
├─ layouts/              AdminLayout（侧边菜单）/ KdsLayout（全屏深色）
├─ types/                RouteMeta 等全局类型
├─ styles/               Tailwind + 设计令牌
└─ modules/              业务域（各自含 api/views/components/composables）
   ├─ auth/              登录、强制改密、403、会话恢复
   ├─ dashboard/         经营概览 + 待办中心（HqInsights）
   ├─ employee/          员工管理（仅超管）：建档/编辑/权限例外/停启用/注销/重置密码/资金 PIN
   ├─ permission/        权限矩阵（RBAC 角色与权限）
   ├─ attendance/        考勤查询（总部职能只读）
   ├─ announcement/      公告管理（发布/撤回/已读回执）
   ├─ store/             组织与门店、顾客端风格与品牌、商品分类、品牌商品库、门店菜品、桌台管理
   ├─ order/             订单管理、售后调整
   ├─ stock/             库存台账、采购入库、盘点核对
   ├─ print/             打印设备、打印模板、分厨路由、打印任务
   ├─ settlement/        日结单
   ├─ cash-shift/        交班记录
   ├─ finance/           期间费用、供应商、应付账款、薪资核算、发薪名册、操作日志
   ├─ report/            销售报表（含时段分布）、资金日报、成本分析、经营总览（含门店日趋势）
   └─ kds/               后厨大屏与 /kds/entry 免登录换票入口
```

## 关键约定

| 约定 | 落点 |
| --- | --- |
| 响应 `{ code, data, message }` 拆包与错误出口 | `src/api/http.ts`、`src/shared/feedback/api-error.ts` |
| access token 仅内存；refresh token 走 HttpOnly Cookie，401 单飞续期重试一次 | `src/api/http.ts`、`src/modules/auth/stores/auth.store.ts` |
| 首屏/刷新静默恢复会话：`/auth/refresh` → `/auth/me` | `src/router/guard.ts` |
| 菜单由路由表 `meta.title/group/roles/hidden` 过滤派生 | `src/router/routes.ts`、`src/layouts/AdminLayout.vue` |
| 页面准入门引用 `@restaurant/shared` 的 `PAGE_ACCESS` / `PAGE_VISIBILITY` | `src/router/routes.ts` 与各页面 |
| 查询/表格使用 TanStack Query/Table；确认弹窗用 reka-ui AlertDialog | 各业务域模块 |
| 环境变量 `VITE_*` 前缀 | `VITE_MAP_TILE_URL`、`VITE_CONSUMER_APP_URL` |

## 命令

```bash
pnpm --filter @restaurant/web-management dev        # 5173，/api 与 /socket.io 代理到 3000
pnpm --filter @restaurant/web-management build      # 类型检查 + Vite 构建
pnpm --filter @restaurant/web-management test       # Vitest 纯函数单测
pnpm --filter @restaurant/web-management typecheck
pnpm --filter @restaurant/web-management lint
```

部署为静态站点，history 模式需 Nginx `try_files $uri $uri/ /index.html`。
