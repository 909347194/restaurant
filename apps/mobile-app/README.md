# apps/mobile-app · 门店宝（员工移动端）

员工用的 React Native（Expo SDK 58）App：门店视角（群聊/现场桌台/代客点单/考勤/我）与总部职能视角（群聊列表/全部门店现场与顾客接待/经营数据/公告/我）两套底栏。定位与功能见 [`docs/系统设计文档/09-移动APP端设计.md`](../../docs/系统设计文档/09-移动APP端设计.md)，真机与 ADB 方法见 [`docs/ops/App真机测试与ADB自动化方案.md`](../../docs/ops/App真机测试与ADB自动化方案.md)。

## 技术栈与目录

React Native 0.88 + Expo SDK 58 + expo-router + NativeWind v4 + RN Reusables + React Query + zustand + Socket.IO。

```
app/                         仅路由壳（(auth) 登录/改密/403，(app)/(tabs) 五 Tab，modals 堆栈）
src/
├─ core/                     env、http（信封/401 单飞续期）、auth、query、realtime、permissions、
│                            notifications、features/availability、navigation/tabs、ui
├─ modules/                  业务页面与组件
│   ├─ auth/                 工号密码登录、强制改密
│   ├─ chat/                 门店群聊（文字/图片/原图/语音对讲）+ 顾客接待（桌聊 + 门店咨询）
│   ├─ store/                门店现场（桌台大盘/桌详情/上菜确认/称重录入/后厨内嵌 KDS）
│   ├─ ordering/             打包外带快单、支付
│   ├─ pos/                  堂食代客点单（换票 WebView）、外带详情
│   ├─ attendance/           GPS 围栏打卡、门店考勤管理（看板/工时/补卡复核）
│   ├─ schedule/             我的排班 + 管理层排班安排
│   ├─ payroll/              我的工资条
│   ├─ announcement/         公告列表/详情/发布
│   ├─ notification/         通知中心
│   ├─ workbench/            工作台入口
│   └─ profile/              我的档案/改密/退出
├─ shared/                   纯函数
└─ components/ui/            RN Reusables 组件
```

依赖方向：`app → src/modules → src/core → src/shared → packages/*`，模块间不互相 import。

## 当前功能要点

- **群聊与顾客接待**：门店群聊支持文字、图片（压缩图 + 原图后台上传）、15 秒语音对讲（Socket 广播不落库）、未读基线、90 天保留；门店页「顾客」列聚合桌台聊天与门店咨询，支持文本/图片/引用/快捷语/失败重试/长按保存，进入即已读，关闭会话只读；仅本店在职员工可读写。
- **门店现场**：桌台大盘实时刷新；桌详情可逐道/整桌标记上菜（同步 KDS 出餐态）；称重菜「待称重」调用 `PATCH /orders/:orderId/items/:itemId/weight` 录入金额（重量选填）；后厨列通过一次性 ticket 打开管理端 `/kds/entry` 内嵌只读 KDS。
- **点单**：堂食代客点单申请一次性 ticket 打开顾客 H5 `/entry`（员工令牌不进 WebView）；打包外带原生快单（`dineType=TAKEOUT`，不挂桌会话，规格/选项必选，提交后可立即收款，待收款单可继续收款）；外带快单不含称重菜自助加购，称重行可在外带详情录入金额。
- **考勤与排班**：任意门店 100 米围栏内 GPS 打卡（时间以服务端为准，不可自助补卡）；迟到/早退/缺卡按班次 5 分钟宽限推导；管理层考勤看板、工时汇总、补卡与复核；本人月历查看排班，店长/厨师长按日期批量保存排班。
- **工资/公告/通知/档案/数据**：本人工资条近 12 个月；公告列表详情、店长 App 发本店公告、首页悬浮最新生效公告；站内通知未读角标与白名单跳转，登录上报 Expo Push Token（远程推送需 `EXPO_PUSH_ENABLED=true` 与 Dev Build/正式包）；经营数据近 7 天/近 30 天/本月/上月、趋势、多店对比与 Top 8。
- **边界**：不提供移动收款/结账/清台/退款；不处理会员营销与在线支付；Expo Go 仅站内通知。

## 配置

`app.config.ts` 读取环境变量写入 `Constants.expoConfig.extra`，`src/core/config/env.ts` 用 Zod 校验：

| 变量 | 说明 |
| --- | --- |
| `APP_VARIANT` | `development` / `preview` / `production`（包名后缀、应用名、渠道） |
| `EXPO_PUBLIC_API_URL` | 必填，以 `/api/v1` 结尾；development 默认 `http://127.0.0.1:3000/api/v1`；preview/production 缺失即构建失败 |
| `EXPO_PUBLIC_SOCKET_URL` | 可省略，默认从 API 地址去掉 `/api/v1` 推导 |
| `EXPO_PUBLIC_CONSUMER_APP_URL` | 顾客 H5 地址，development 默认 `http://localhost:5175`；须与后端 `CONSUMER_APP_BASE_URL` 同源 |
| `EXPO_PUBLIC_MANAGEMENT_APP_URL` | 管理端地址（内嵌 KDS 用），development 默认 `http://localhost:5173`；preview/production 必填 |
| `EAS_PROJECT_ID` | 仅 EAS 构建注入，不入库 |

复制 `.env.example` 为 `.env.local`；真机联调把地址改为电脑局域网 IP 或隧道地址，修改后重启 Metro。

## 开发、测试与构建

```bash
cd apps/mobile-app
pnpm start             # Metro :8081（Expo Go SDK 58 扫码或 exp://<ip>:8081）
pnpm start:lan
pnpm typecheck && pnpm lint
pnpm test              # Vitest 纯函数单测
pnpm build             # expo export ios/android
pnpm eas:dev           # EAS Dev Build（APK，支持远程推送）
pnpm eas:preview       # EAS preview
pnpm eas:prod          # EAS production
```

云主机/跨网真机联调可在仓库根目录执行 `bash scripts/dev/expo-tunnel.sh`（自愈数据库、拉起 API/H5/Metro、创建 API/H5/Metro 隧道并生成二维码；`--status` / `--metro-only` / `--stop` / `--clear`）。
