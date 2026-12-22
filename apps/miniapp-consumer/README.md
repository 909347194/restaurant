# @restaurant/miniapp-consumer

顾客点单小程序（微信首发，后续可扩展支付宝 / 抖音小程序）。设计讨论见
[`docs/design/2026-12-20-顾客小程序设计.md`](../../docs/design/2026-12-20-顾客小程序设计.md)；
P0/P1 体验优化、未来能力预留与审查清理记录见
[`docs/design/2026-12-21-顾客端P0P1体验优化与预留.md`](../../docs/design/2026-12-21-顾客端P0P1体验优化与预留.md)。

## 技术栈

- **Taro 4.3.3（webpack5 编译器）+ React 18 + TypeScript**
- **Tailwind CSS 4 + weapp-tailwindcss 5**（`WeappTailwindcss` webpack 插件唯一接管生成，`@import "tailwindcss"` 入口，不再叠加 `@tailwindcss/postcss`）
- **React Query** 管服务端状态，**zustand** 管壳层状态
- 业务逻辑与 API 定义来自 `@restaurant/consumer-core` / `@restaurant/shared`，本包不重复实现
- 基础组件来自 `@restaurant/ui-react`（与网页端 shadcn-vue 同一套语义 token 与 cva/cn 风格），已用于规格/购物车弹层、数量步进器与 Loading/Error/Empty 状态；`src/shared/ui` 只保留与具体门店主题绑定的页面壳（PageRoot、states 包装）；其余页面在 M5 全量替换

## 常用命令

```bash
# 在仓库根目录执行
pnpm --filter @restaurant/miniapp-consumer dev:weapp     # 微信：监听构建，产物 dist/，用微信开发者工具打开本目录
pnpm --filter @restaurant/miniapp-consumer build:weapp   # 微信：生产构建
pnpm --filter @restaurant/miniapp-consumer build:alipay  # 支付宝：预留构建（已可编译，待配置 appid/后端渠道后联调）
pnpm --filter @restaurant/miniapp-consumer build:tt      # 抖音：预留构建（已可编译，待配置 appid/后端渠道后联调）
pnpm --filter @restaurant/miniapp-consumer typecheck     # 类型检查（已纳入根 turbo typecheck）
pnpm --filter @restaurant/miniapp-consumer lint          # ESLint（已纳入根 turbo lint）
```

本地开发先复制 `.env.example` 为 `.env.local`，配置 `TARO_APP_API_BASE_URL`。
微信开发者工具导入本目录（`project.config.json` 的 `miniprogramRoot` 指向 `./dist`），
AppID 先用 `touristappid` 占位；正式 AppID 通过本地 `project.private.config.json` 覆盖，不入库。
本地联调需在开发者工具勾选“不校验合法域名”。

## 目录结构

```
apps/miniapp-consumer
├── config/                     # Taro 构建配置（index.ts 基础 / dev.ts / prod.ts）
├── types/                      # 全局类型声明（Taro、TARO_APP_* 环境变量）
├── project.config.json         # 微信开发者工具项目配置
├── src/
│   ├── app.tsx                 # 入口：Provider + 启动恢复游客/会员态 + 游客/会员 401 分流
│   ├── app.config.ts           # 页面注册 + 3 个 Tab（首页 / 点单 / 我的）
│   ├── platform/               # 平台适配层（页面只 import `@/platform`）
│   │   ├── auth.ts             #   静默登录取 code（Taro.login，provider 按 TARO_ENV 映射）
│   │   ├── scan.ts             #   扫一扫（Taro.scanCode）
│   │   ├── storage.ts          #   持久化（Taro 同步存储）
│   │   ├── theme.ts            #   导航栏主题（Taro.setNavigationBarColor）
│   │   ├── request.ts          #   Taro.request 封装，对齐 H5 的 ConsumerApiError / 401 语义
│   │   ├── realtime.ts         #   实时通道（Taro.connectSocket 直连 Socket.IO v4，握手/心跳/退避重连）
│   │   ├── payment.ts          #   在线支付预留适配器（当前 available=false，未开通不展示假按钮）
│   │   └── index.ts            #   统一出口
│   ├── shared/                 # 壳层共享（与业务模块解耦）
│   │   ├── api/                # consumer-core API 单例（createConsumerApi）
│   │   ├── config/env.ts       # 环境变量读取
│   │   ├── constants/storage.ts# 存储 key 约定（`consumer_miniapp:` 前缀）
│   │   ├── query/client.ts     # React Query QueryClient
│   │   ├── stores/             # zustand：guest（游客桌会话，过期自动清理）/ member（微信登录态）
│   │   ├── theme/              # useStoreTheme：主题 class + 强调色 CSS 变量
│   │   ├── ui/                 # PageRoot / Loading/Error/Empty 包装（基础组件来自 @restaurant/ui-react）
│   │   ├── lib/                # cn() / toast / format / scan（二维码解析）
│   │   └── hooks/              # 业务无关 hooks（预留）
│   ├── styles/                 # index.css（Tailwind/weapp-tailwindcss 入口）、theme.css（设计令牌）
│   ├── assets/                 # avatar-default.png 默认头像、tabbar/ 三组 Tab 图标（未选/选中）
│   └── modules/                # 业务模块（每个模块自带页面/组件/查询）
│       ├── home/               # 首页 Tab：门店列表 + 扫一扫 + 当前桌会话 + 登录态 + 最近订单
│       ├── order/              # 点单 Tab：当前桌会话入口
│       ├── profile/            # 我的 Tab：微信登录/退出登录、当前桌会话、历史订单入口
│       ├── store/              # 门店预览（只预览与引导扫码，不直接点单）
│       ├── scan/               # 扫码解析/默认人数开台（服务端要求时保留选人数兜底）
│       ├── menu/               # 菜单（两模板）+ 改人数/呼叫服务员/付款提示 + components（MenuItemCard/OptionSheet）
│       ├── cart/               # 共享购物车 / 提交确认单 / 行归属标签
│       ├── orders/             # 当前桌订单
│       ├── history/            # 我的订单（会员跨桌历史，分页加载）
│       ├── member/             # 会员登录/登出动作钩子（首页与「我的」共用）
│       └── session/            # 会话查询基座与实时 Hook（use-session-queries / use-session-realtime）
```

每个模块目录内按需扩展 `components/`、`queries.ts` 等，不在本包内复制 `consumer-core` 的 API、类型或金额计算。

## 菜单生成与一致性（与桌面端、管理端同源）

- 菜单只由后端 `buildConsumerMenu(storeId)` 统一生成（读 `categories / storeGoods / goods / goodsSkus / optionGroups / options` 同一组表）；管理端与门店桌面端改的是同一数据源，小程序**不本地拼菜单、不维护副本**。
- 小程序只调 `consumerApi.getMenu(token)`（`/api/v1/consumer/menu`）；页面 `onShow` / 下拉刷新时失效 `consumerQueryKeys.all(sessionId)`；刷新节奏复用 `CONSUMER_QUERY_TIMING`（menu 60s、session/cart 15s）；实时通道接入后监听 `consumer:menu:changed`，**同时失效 `menu` 与 `cart`**（菜单变化会影响购物车可售状态与算价）。
- `ConsumerMenu.version` 暂不作为比较依据：后端当前取现存行 `updatedAt` 最大值，删除行时可能不变或回退；待后端提供单调 revision 后再用于条件请求。
- 提交订单时由服务端事务内再次校验售罄/下架/规格/价格并重算金额（`createOrderInTx`）；小程序不信任本地价格、不自行算应付金额，提交/加购失败时同样失效 `menu` 与 `cart`（必要时刷新 `session`）。
- 详细约定见 `docs/design/2026-12-20-顾客小程序设计.md` §10.7、`docs/design/2026-12-21-顾客端P0P1体验优化与预留.md` 与 `src/modules/menu/README.md`。

## 与 web-consumer / web-management 的约定（详见设计稿 §十）

- **同名包只复用、不复制**：API 契约、类型、金额计算、查询键，以及菜单分组（`groupConsumerMenu`）、订单进度统计（`countConsumerOrderStatuses`）、凭据过期（`isCredentialExpired`）、桌码错误文案（`qrResolveErrorCopy`）、不可点单原因（`sessionOrderBlockReason`）都从 `@restaurant/consumer-core` / `@restaurant/shared` 引入，H5 与小程序共用同一份规则；本包只做页面、交互与平台适配。
- **存储隔离**：小程序 key 统一 `consumer_miniapp:` 前缀（如 `consumer_miniapp:guest:${sessionId}`、`consumer_miniapp:member:session`），不与 H5 的 `consumer_guest:` 冲突。
- **后端命名空间**：只调用 `/api/v1/consumer/*`，只做加法；本包不新增管理/配置入口（配置写端只有 web-management）。
- **端分工**：H5 是分享/预览/桌面浏览的基准；小程序负责扫码、桌会话点单、微信登录与支付唤起。前台支付与在线支付都是共享订单/支付域的两种方式，小程序只展示不使用。
- **只支持小程序端**：`outputRoot: dist` 可构建 weapp / alipay / tt，不产出 H5。
- **不做会员折扣与积分**：会员态只承载身份/头像/历史订单。

## 新增小程序平台（如支付宝 / 抖音）

1. `package.json` 已预置 `@tarojs/plugin-platform-alipay` / `@tarojs/plugin-platform-tt` 与 `dev/build:alipay`、`dev/build:tt` 脚本（三端均已验证可编译）。
2. `src/platform/*` 统一使用 Taro 跨端 API，`CLIENT_PLATFORM` / `AUTH_PROVIDER` / `PLATFORM_TEXT` 在 `shared/config/env.ts` 按 `TARO_ENV` 自动映射，页面与业务代码无需改动；如某端有无法统一的 API 差异，再补 `*.alipay.ts` / `*.tt.ts` 覆盖。
3. 平台上线前需在对应开放平台配置 request/socket 合法域名、隐私协议与 `project.*.json`；后端再补对应登录 provider（`ALIPAY` / `DOUYIN`）的 appid/secret 与换取接口。
4. `app.config.ts` 的 `tabBar` 如某端字段有差异，可用 Taro 多端配置拆分 `app.config.weapp.ts` 等。
4. `config/index.ts` 增加 `alipay` / `tt` 配置段（编译目标由 `taro build --type` 指定）。

## 构建注意（共享包源码编译）

`@restaurant/shared` / `@restaurant/consumer-core` 以 TS 源码直出，且源码内用 NodeNext 的 `./x.js` 说明符：
- `mini.webpackChain` 的 `resolve.extensionAlias` 负责把 `.js` 解析到 `.ts`；
- 还需在 `mini.compile.include` 纳入 `packages/shared/src` 与 `packages/consumer-core/src`，否则 webpack 会把共享包的 `.ts` 当普通 JS 解析报 `ModuleParseError`。
- `@restaurant/shared` 已提供 `/constants` 纯常量子入口；小程序与 `consumer-core`/H5 运行时只从 `@restaurant/shared/constants` 导入，schema/zod 仅用于类型推导（编译后擦除），小程序 `vendors.js` 由 133KB 降至 76KB、`common.js` 由 104KB 降至 54KB，产物中不再包含 zod。


## 样式单位与图标约定

- 小程序 `designWidth: 750` 且开启 `pxtransform`：标准 Tailwind spacing 由 weapp-tailwindcss 的 `rem2rpx` 输出 `--spacing: 8rpx`，但 Tailwind 任意 `px` 类会被 1:1 转成 `rpx`（在 375 宽屏缩水一半）。**禁止写 `text-[14px]` 这类任意 px 类**；需要任意值时按 2 倍写 `rpx`（如 `text-[28rpx]`），`calc()` 内的 px 同样要换算。
- 固定底栏统一用 `.c-safe-bottom`（`calc(40rpx + env(safe-area-inset-bottom))`），不要只写 `pb-*`。
- 小程序线性图标统一用 `src/shared/ui/glyph-icon.tsx`（`.glyph-*` 纯 CSS 绘制，继承 `currentColor` 和字号），不要混用 `⌗`、`↻`、`袋` 等字符或 emoji。
- 触控热区：共享 `Button size="icon"` 与 `QuantityStepper` 已带 `.c-hit`（88rpx 伪元素热区），自定义小按钮可加 `c-hit`/`c-press`；输入框字号用 `32rpx` 并通过 `placeholderClass="c-input-placeholder"` / `c-textarea-placeholder` 统一样式。

## 当前状态

- ✅ 工程目录、Taro 4 webpack5、Tailwind CSS 4 + weapp-tailwindcss、平台适配层、zustand 壳层 store
- ✅ M1 主题/模板上移至 `consumer-core`；小程序 6 套主题 CSS 变量 + `useStoreTheme`
- ✅ M2 游客点单闭环页面：首页 / 门店预览 / 扫码开台 / 点单 Tab / 菜单（两模板 + 规格弹层）/ 购物车 / 当前桌订单 / 我的 / 我的订单空态；`typecheck`/`lint`/`build:weapp` 通过，待连本地后端走通
- ✅ M3 微信登录与会员历史订单：`Taro.login` → 登录/登出、会话内绑定与解绑（共享购物车不丢）、首页与「我的」真实登录态、最近订单、历史订单分页、会员 401 只清会员态；后端接口与迁移见 `apps/api/migrations/0035_consumer_members.sql`，微信后台需配置 `WECHAT_MINI_APPID` / `WECHAT_MINI_SECRET` 与 request 合法域名
- ✅ M1：`@restaurant/ui-react` 基座建立并接入弹层/步进器/状态视图；本机 PostgreSQL 14 + Redis 6 已配置，`consumer-auth` / `consumer-ordering` / `qr-open-session` 集成测试 34 项通过
- ✅ M4 实时通道：`consumer-core/socketio.ts` 编解码 + `platform/realtime.ts` 直连 Socket.IO v4；事件失效（菜单变更 menu+cart、门店公开配置变更 session+menu+cart，与 H5 共用映射）、每次 connected 全量失效、断线轮询兜底、切后台暂停轮询、菜单页实时状态指示
- ✅ M5 组件与视觉资源：全部交互组件迁移 `@restaurant/ui-react`；Tab 图标与默认头像资源就绪
- ✅ 顾客端 P0/P1 体验优化（与 H5 同源）：默认 2 人开台且可同桌改人数；同桌购物车/订单/人数实时协同轻提示与「我加的/同桌加的」归属；提交前全桌确认单；`ON_PAY` 持续付款引导与顾客状态映射；呼叫服务员（落库 + 桌面提醒 + 30 秒去重）；最小埋点（扫码/看菜单/加购/提交/呼叫/改人数）。未来项：在线支付适配器契约、外带/自取、订单菜品归属、等待时间、门店短公告、员工 ACK 等见预留文档
- ✅ 多端预留：支付宝/抖音平台插件与构建脚本就绪，`build:alipay` / `build:tt` / `build:weapp` 均通过；登录/扫码/存储/主题/实时适配器统一基于 Taro 跨端 API，平台文案与渠道由 `TARO_ENV` 映射
- ✅ 顾客端 UI/交互审查修复：小程序任意 px→2x rpx、安全区、H5 输入 16px、对比度/等宽数字、两行会话头、触控热区、弹层关闭、搜索清空、人数校验、Textarea 与 `GlyphIcon` 图标体系；详细记录见 `docs/design/2026-12-21-顾客端P0P1体验优化与预留.md` §五
- ⏳ 待下一阶段：6 套主题视觉走查、隐私合规/合法域名配置、真机与开发者工具联调验收；微信真机登录需配置 `WECHAT_MINI_APPID/SECRET` 与 request/socket 合法域名