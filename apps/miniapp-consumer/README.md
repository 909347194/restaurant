# @restaurant/miniapp-consumer · 顾客小程序

顾客点单与门店咨询小程序，微信首发，预留支付宝/抖音构建；与 `web-consumer` 共用 `packages/consumer-core` 的业务逻辑、API 与查询键。详细设计见 [`docs/系统设计文档/08-微信小程序端设计.md`](../../docs/系统设计文档/08-微信小程序端设计.md)。

## 技术栈

Taro 4.3.3（webpack5）+ React 18 + TypeScript + Tailwind CSS 4 + weapp-tailwindcss 5 + React Query + zustand + `@restaurant/consumer-core` + `@restaurant/shared` + `@restaurant/ui-react`。

## 页面（`src/app.config.ts`）

底部 Tab：首页 / 点单 / 我的。

| 页面 | 文件 | 能力 |
| --- | --- | --- |
| 首页 | `modules/home/index` | 门店/扫码入口、登录态、当前桌会话、最近订单 |
| 点单 Tab | `modules/order/index` | 当前桌会话入口 |
| 我的 | `modules/profile/index` | 微信登录/退出、当前桌会话、历史订单入口 |
| 扫码 | `modules/scan/index` | 解析桌码、默认人数开台 |
| 门店预览 | `modules/store/index` | 门店公开信息与扫码引导 |
| 菜单 | `modules/menu/index` | 分类/菜品/规格口味弹层、称重菜单位、改人数、呼叫服务员、付款提示 |
| 购物车 | `modules/cart/index` | 共享购物车、全桌确认单、行归属标签 |
| 本桌订单 | `modules/orders/index` | 当前桌订单与状态 |
| 历史订单 | `modules/history/index` | 会员跨桌历史订单分页 |
| 桌台聊天 | `modules/chat/index` | 文本/图片/快捷语、弱网草稿与重试 |
| 联系门店 | `modules/store-contact/index` | 选择门店发起咨询 |
| 门店咨询 | `modules/store-chat/index` | 与门店的售前咨询对话 |

## 实现约定

- **共享领域逻辑**：菜单分组、订单进度、金额计算、凭据过期、桌码错误文案、不可点单原因、聊天/咨询状态机全部来自 `consumer-core`/`shared`，不在小程序重复实现。
- **平台适配层**（`src/platform/*`）：`storage`（`consumer_miniapp:` 前缀，游客/会员令牌分开）、`auth`（`Taro.login` → 后端微信登录，未配置时游客可用）、`scan`、`theme`、`request`、`realtime`（Socket.IO v4 经 Taro Socket）、`payment`（`available=false`，不渲染支付按钮）。
- **菜单与下单**：只调用 `/api/v1/consumer/menu`（`buildConsumerMenu` 统一读模型）；称重菜可加购落单，金额待员工录入前显示「待称重」；提交订单由服务端事务校验并重算金额。
- **实时**：与 H5 共用事件失效映射（购物车/会话/订单/菜单/门店配置/聊天/咨询）；断线轮询兜底，切后台暂停轮询。
- **样式**：webpack `resolve.extensionAlias` 将 `.js` 解析到 `.ts`，`mini.compile.include` 纳入 `packages/shared/src` 与 `packages/consumer-core/src`；`designWidth: 750` + `pxtransform`，禁止任意 `px` 类（任意值按 2 倍写 rpx），固定底栏 `.c-safe-bottom`，触控热区 `.c-hit`/`.c-press`；线性图标用 `GlyphIcon`。
- **运行时只从 `@restaurant/shared/constants` 导入常量**，schema 仅用于类型推导以控制包体。

## 配置与构建

```bash
cp .env.example .env.local      # 填 TARO_APP_API_BASE_URL（也可配 TARO_APP_SOCKET_URL）
pnpm --filter @restaurant/miniapp-consumer dev:weapp      # 监听构建，产物 dist/
pnpm --filter @restaurant/miniapp-consumer build:weapp
pnpm --filter @restaurant/miniapp-consumer build:alipay
pnpm --filter @restaurant/miniapp-consumer build:tt
pnpm --filter @restaurant/miniapp-consumer typecheck
pnpm --filter @restaurant/miniapp-consumer lint
```

- 微信开发者工具导入项目根目录（`miniprogramRoot` 指向 `./dist`）；本地联调取消「不校验合法域名」；AppID 用 `project.private.config.json` 覆盖，不入库。
- 微信登录需后端配置 `WECHAT_MINI_APPID`/`WECHAT_MINI_SECRET`；正式发布需在开放平台配置 request/socket 合法域名与隐私协议。
- 支付宝/抖音当前完成工程构建适配，后端仅实现微信登录渠道，未接入对应发布配置。
- 代码可构建产出三端产物；当前没有已发布的线上小程序版本。
