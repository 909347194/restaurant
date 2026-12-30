# 移动 APP 端设计（`mobile-app`）

## 1. 定位

`apps/mobile-app` 是面向全体员工的 React Native（Expo SDK 58）应用：门店员工/管理层使用门店视角，总部职能人员（超管、财务）使用总部视角；同时承载堂食代客点单、外带快单、顾客接待、现场桌台与后厨协作。收款、结账、清台仍在桌面收银台执行。

## 2. 技术栈与目录

- React Native 0.88 + Expo SDK 58（托管工作流）+ expo-router + NativeWind v4 + RN Reusables；EAS Build 出包。
- 目录：`app/` 仅放路由壳；`src/modules/<域>/` 放业务页面与组件；`src/core/` 放 env/http/auth/query/realtime/permissions/features/navigation/ui 基建；`src/shared/` 放纯函数；`components/ui/` 为 RN Reusables 组件。
- 依赖方向：`app → src/modules → src/core → src/shared → packages/*`，模块之间不互相 import。

## 3. 导航与角色视角

底部 Tab 由 `src/core/navigation/tabs.ts` 的 `TAB_SPECS` 驱动：

- **门店视角**（非总部职能域）：首页（门店群聊）/ 门店（现场·顾客·后厨）/ 点单（中央凸起）/ 考勤 / 我。
- **总部视角**（总部职能域）：首页（群聊列表）/ 门店（全部门店现场与顾客接待）/ 数据（经营数据，按 `report:sales:read` 显示）/ 公告 / 我。

工作台 `/workbench` 入口由 `src/modules/workbench/entries.ts` 的 `WORKBENCH_ENTRIES` 数据驱动（按权限谓词显示）：门店管理组含「考勤管理」「排班与休息安排」，经营与信息组含「公告」「经营数据」。门店视角另有个人档案、通知中心等入口。

## 4. 功能现状

### 4.1 首页与沟通

- **门店群聊**：首页按角色域展示本店群或总部可见门店群列表；支持文字、图片（端内压缩上传 + 原图后台上传，长按保存原图）、语音对讲（长按 15 秒以内，Socket 瞬时广播，不落库不落盘）；未读按已读基线计算，停留会话即已读；消息文字与图片默认保留 90 天。
- **顾客接待**：门店页「现场 / 顾客」两列中的顾客列，聚合本店活跃桌台聊天与门店咨询（可按类型筛选）；进入单桌/咨询对话支持文本、图片（拍照/相册压缩）、引用回复、快捷短语、乐观发送与失败重试、长按保存相册；进入即标已读；已关闭会话或门店关闭咨询开关后只读。仅本店在职员工可读写，总部/财务/跨店不提供入口。
- **通知中心**：站内通知列表（今天/昨天/更早分组、未读角标、点击按白名单路由跳转、乐观已读）；登录后上报 Expo Push Token，退出前注销；远程推送需 `EXPO_PUSH_ENABLED=true` 与 Dev Build/正式包，Expo Go 仅站内通知。

### 4.2 门店现场（只读 + 上菜/称重）

- 现场大盘：按区域展示本店桌台与占用状态（实时推送 + 轮询兜底）；点桌卡查看桌况、账单与已点菜品。
- 上菜确认：前厅员工可逐道勾选已上菜或整桌确认上齐（`PATCH /table-sessions/:id/served-items`），KDS 与桌台出餐态同步更新。
- 称重录入：桌台/外带详情中称重菜「待称重」可打开称重录入浮层，调用 `PATCH /orders/:orderId/items/:itemId/weight` 录入金额（重量选填），订单应收实时更新；未录入完成的订单不能收款。
- 后厨列：内嵌 WebView 打开本店只读 KDS（`/kds/entry?ticket=...` 一次性换票免登录，复用管理端 KDS 页面，同一套数据与实时同步）。

### 4.3 点单与代客

- **堂食代客点单**：选桌/开台 → 申请一次性 ticket（120 秒）→ WebView 打开 H5 `/entry` 换顾客凭证并进入点单；员工令牌不进入 WebView。
- **打包外带**：App 原生极简快单，直接调用员工 `POST /orders`（`dineType=TAKEOUT`，不挂桌会话），支持规格/选项必选校验、提交后可立即收款（`PayOrderSheet` 复用收款接口）；待收款外带单在页头继续收款。当前外带快单不提供称重菜自助加购；称重行可从外带详情录入金额。
- **顾客点单模式**：App 内为 `web-consumer` WebView 壳（原生扫码 → 同源校验 → 加载点单页），不复制第二套点单 UI。

### 4.4 个人与门店运营

- **排班**：员工查看本人月历（上班/休上午/休下午/休全天及在岗区间）；店长/厨师长在「排班与休息安排」按日期为在职员工批量保存排班（事务 + 操作日志）；总部不绑定门店不排班。
- **考勤**：员工在任意门店 100 米围栏内 GPS 打卡（借调/跨店记录归属就近门店），时间以服务端为准，不可自助补卡；迟到/早退/缺卡按班次与 5 分钟宽限推导。门店管理层在「考勤管理」查看看板与工时汇总、补卡与复核（`attendance:read` 与 `attendance:manage` 分离）。
- **工资**：本人工资条（按月，返回应发/扣款/实发与明细，近 12 个有记录月份）。
- **公告**：员工只读公告列表与详情（自动记已读）；店长在 App 发布本店公告；总部在管理端发布全公司/指定门店公告；首页顶部悬浮条展示当前生效最新公告。
- **个人中心**：本人档案只读（敏感字段默认打码可点眼睛显示）、修改密码、通知入口等。

### 4.5 经营数据

- 经营数据页（`report:sales:read`）：近 7 天/近 30 天/本月/上月快捷区间；净销售额、原始流水、订单数、客单价、自绘趋势柱状图、多店对比与商品排行 Top 8；无权限显示明确无权限提示。

## 5. 配置与构建

| 变量 | 说明 |
| --- | --- |
| `APP_VARIANT` | `development` / `preview` / `production`，决定包名后缀、应用名与渠道 |
| `EXPO_PUBLIC_API_URL` | 必须以 `/api/v1` 结尾；development 默认 `http://127.0.0.1:3000/api/v1`；preview/production 缺失即构建失败 |
| `EXPO_PUBLIC_SOCKET_URL` | 默认由 API 地址去掉 `/api/v1` 推导 |
| `EXPO_PUBLIC_CONSUMER_APP_URL` | 顾客 H5 根地址，必须与后端 `CONSUMER_APP_BASE_URL` 同源；dev 默认 `http://localhost:5175` |
| `EXPO_PUBLIC_MANAGEMENT_APP_URL` | 管理端根地址（内嵌 KDS `/kds/entry` 使用）；preview/production 必填；真机需填手机可访问的局域网/隧道地址 |

- 配置集中在 `app.config.ts` 与 `src/core/config/env.ts`（Zod 校验，经 `Constants.expoConfig.extra` 读取）；`EAS_PROJECT_ID` 由环境注入，不入库。
- 命令：`pnpm start`（Metro）、`pnpm start:lan`、`pnpm typecheck`、`pnpm lint`、`pnpm test`、`pnpm build`（`expo export` 双端）、`pnpm eas:dev|preview|prod`。
- 云主机真机联调可使用 `scripts/dev/expo-tunnel.sh`（自愈数据库、拉起 API/H5/Metro 与隧道并生成二维码）；真机测试流程见 `docs/ops/App真机测试与ADB自动化方案.md`。

## 6. 当前边界

- 不提供移动收款、结账、清台、退款；相关操作在桌面收银台完成。
- 顾客点单为 H5 WebView 壳，不是原生重写的点单 UI。
- 打包外带快单不支持称重菜自助加购；称重录入覆盖已有订单的称重行。
- 远程推送仅支持 Dev Build/正式包；Expo Go 下仅站内通知。
- 不处理会员营销、在线支付网关、电子发票等能力。
