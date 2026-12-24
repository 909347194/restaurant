# apps/mobile-app · 门店宝（员工移动端）

React Native 0.88 + Expo SDK 58（托管工作流）+ expo-router + NativeWind v4 + React Native Reusables。
一套代码出 iOS / Android，EAS Build 云端出包。服务对象是**全体员工**：员工自助（签到、排班、工资、公告）+ 管理层动作（考勤、排班、沟通）+ 店内移动作业（代客点单、结账）。

设计与决策理由见 [`docs/design/2026-12-20-移动APP工程结构与信息架构设计.md`](../../docs/design/2026-12-20-移动APP工程结构与信息架构设计.md)。

## 快速开始

```bash
# 仓库根目录，首次
pnpm install

cd apps/mobile-app
cp .env.example .env.local     # 按需改 EXPO_PUBLIC_API_URL / EXPO_PUBLIC_SOCKET_URL / EXPO_PUBLIC_CONSUMER_APP_URL / EXPO_PUBLIC_MANAGEMENT_APP_URL
pnpm start                     # Expo dev server（扫码进 Expo Go 或 dev client）
pnpm start:lan                 # 真机局域网：自动识别当前 WLAN IP，写入 .env.local 并启动

pnpm ios / pnpm android        # 本机模拟器（需 macOS + Xcode / Android Studio）
pnpm typecheck                 # tsc --noEmit，必须 0 error
pnpm build                     # expo export 双端，验证 bundle 可产出
```

> 真机调试开发变体需要 dev client：`pnpm eas:dev`，或本地 `npx expo run:ios|run:android` 生成原生工程（`ios/`、`android/` 已被 gitignore）。

## 目录约定

```
app/            只放路由（文件即路由），页面实现一律在 src/modules
src/core/       端内基建：env / http / auth / query / realtime / permissions / features / ui 基件
src/modules/    业务竖切，一个目录一个域（auth workbench profile attendance schedule
                payroll announcement chat inbox report pos ordering）
src/shared/     纯函数（表单校验、金额格式化），无副作用
components/ui/  RN Reusables 组件，CLI 托管，不手改
lib/            cn() 与主题常量
```

依赖方向严格单向：`app → src/modules → src/core → src/shared → packages/*`。跨模块协作走 `core` 暴露的钩子（例如 `setSessionExpiredHandler`），模块之间不互相 import。

## 新增一个页面

1. 建 `src/modules/<域>/screens/<名字>-screen.tsx`，用 `Screen` + `ScreenHeader` 包住内容。
2. 在 `app/(app)/<路由名>.tsx` 里只写三行：import 屏、`export default`、无逻辑。
3. 若该入口需要出现在工作台，改 `src/modules/workbench/entries.ts` 加一条数据（含 `visible` 谓词），**不要**在页面里写角色判断。
4. 需要后端但后端没有：在 `src/core/features/availability.ts` 登记 `app: 'pending'` + `backend: 'missing'`，页面渲染 `FeaturePendingScreen`。**不要造假数据。**

## 新增一个 RN Reusables 组件

```bash
cd apps/mobile-app
npx @react-native-reusables/cli@latest add <component>   # 一次只加一个！
npx @react-native-reusables/cli@latest doctor            # 体检：Root Layout / Theme 是否齐
```

批量 `add a b c` 会**静默失败**（只打印 "Installing dependencies"，不落盘）。已接入：`text button card input label badge separator skeleton icon avatar`。

## 改主题色

| 位置 | 作用 |
| --- | --- |
| `global.css` | CSS 变量（亮/暗两套 HSL），NativeWind 语义色 `primary / secondary / muted / destructive / success / warning / info` 的源头 |
| `tailwind.config.js` | 把 CSS 变量映射成 `bg-primary` 这类类名；动画、hairline 边框在此 |
| `lib/theme.ts` | `SYSTEM_COLORS`（原生组件用色）、`TAB_COLORS`（底部 Tab 亮/暗配色）、`NAV_THEME`（导航主题，给 `expo-router/react-navigation`） |

三处要一起改：语义色管 className，`SYSTEM_COLORS` 管不认 className 的原生组件（状态栏、ActivityIndicator），`TAB_COLORS` 管 Tab 栏。**不要从 `@react-navigation/native` 裸引主题**（pnpm 严格布局会解析不到），用 `expo-router/react-navigation` 子路径。

## 环境与变体

`APP_VARIANT = development | preview | production` 决定包名后缀、显示名与 API 地址来源（见 `app.config.ts`）。

- **应用标识**集中在 `app.config.ts` 顶部的 `APP_IDENTITY`（`bundleId: com.restaurant.mobileapp` / `slug` / `scheme`）。生产包名一经建应用永不再改。
- **API 地址**：development 默认 `http://127.0.0.1:3000/api/v1`；**preview / production 必须提供 `EXPO_PUBLIC_API_URL`**（且以 `/api/v1` 结尾），否则构建当场失败——配置里不内置占位域名。EAS 上通过 `eas env:create` 按环境注入；`EXPO_PUBLIC_SOCKET_URL` 可省略，会从 API 地址推导。
- **管理端地址**：`EXPO_PUBLIC_MANAGEMENT_APP_URL` 指向 web-management 根地址（dev 默认 `http://localhost:5173`；preview / production 缺失即抛错）。门店「后厨」列通过 WebView 打开 `<管理端>/kds/entry?ticket=…`，由 App 申请一次性换票、Web 兑换本店只读 KDS 会话，不走管理端登录；真机/局域网联调时需填手机可访问的地址（如 `http://<电脑局域网 IP>:5173`，或与 API 一致的隧道域名），不能只写 `localhost`。
- **点单页地址**：`EXPO_PUBLIC_CONSUMER_APP_URL` 指向 web-consumer 根地址（dev 默认 `http://localhost:5175`，**须与 API 的 `CONSUMER_APP_BASE_URL` 同源**——后端签发的桌码 `scanUrl` 用它，写成 `127.0.0.1` 会被同源校验判成外站码）；preview / production 缺失同样抛错。顾客点单模式是 web-consumer 的 WebView 壳（原生扫码 → 同源校验 → 加载点单页），App 内不复制第二套点单 UI，详见设计文档 §9；部署前提见 §9.6，跨端联动见 §13。
- **`EAS_PROJECT_ID`**：`eas init` 后经环境变量注入，不进仓库。
- 运行时配置统一从 `Constants.expoConfig.extra` 读，由 `src/core/config/env.ts` 用 Zod 校验；`process.env` 在 RN 里只有 `EXPO_PUBLIC_*` 静态字面量会被内联，别用它做动态判断。

| 命令 | 说明 |
| --- | --- |
| `pnpm eas:dev` | development profile（dev client + APK，channel development） |
| `pnpm eas:preview` | preview profile（内测 APK） |
| `pnpm eas:prod` | production profile（autoIncrement） |

## 门店群媒体与权限

门店群（首页）除文字外支持语音对讲与图片消息，权限/存储口径见 [`docs/design/2026-12-20-移动APP门店群自动建群设计.md`](../../docs/design/2026-12-20-移动APP门店群自动建群设计.md) §0.4：

- **语音**：长按输入框 320ms 录 16kHz 单声道 m4a，上滑 72px 取消，最长 15s；只通过 Socket 瞬时广播，**不落库、不落盘**，刷新/重进/切店即消失。
- **图片**：**上传压缩、保存原图**。相机按钮拍照 → 压缩成 JPEG（最长边 1280 / 质量 0.72，超限降 960 / 0.52）→ `POST /api/v1/chat/images` 用于聊天展示；消息发送成功后后台把本机原图以原生二进制上传到 `POST /api/v1/chat/images/:messageId/original`（JPEG/PNG/WebP ≤20MB；HEIC 只做原尺寸转码），完成后静默补 `originalUrl`。长按图片申请相册写入权限后优先保存原图，原图未上传完成/失败时回退压缩图。服务端文件落在 `apps/api/uploads/chat`（`CHAT_UPLOAD_DIR` 可覆盖）。
- **保留期**：文字与图片（压缩图 + 原图）默认保留 90 天（`STORE_CHAT_RETENTION_DAYS`），启动 + 每 24h 清理过期 DB 行与图片文件。
- **原生权限**：相机/麦克风/相册读写文案集中在 `app.config.ts`（`expo-camera` / `expo-image-picker` / `expo-media-library` / `expo-audio` config plugin）。Expo Go 使用宿主 App 自带权限声明，**不应用本工程 config plugin**；验证中文权限文案与 Android `RECORD_AUDIO` 需 dev client / 正式包。

## 顾客接待（门店页 · 顾客列）

按 [`docs/design/2026-12-22-顾客扫码聊天与门店接待设计.md`](../../docs/design/2026-12-22-顾客扫码聊天与门店接待设计.md) 与 [`docs/design/2026-12-22-员工APP门店页顾客接待设计.md`](../../docs/design/2026-12-22-员工APP门店页顾客接待设计.md) 实现（仅员工 APP 端）：

- **入口落位**：底部「首页」保持同事群不变；底部「门店」页顶部改为等宽两列 Tab「现场 / 顾客」，首次默认「现场」并记住上次选择。`顾客` 列与底部「门店」Tab 共用 `GET /chat/guest/overview` 总未读角标；切换列不清未读，只有进入单桌对话页才 `POST /chat/guest/read`。
- **单桌对话** `/guest-chat/[sessionId]`：消息正序、历史翻页、引用回复、快捷短语（收到 / 马上来 / 请稍等 / 好的）、图片（拍照/相册，发送前整屏预览）、乐观发送与失败重试；滚动翻历史时新消息不强行拉底，显示「N 条新消息」胶囊并明显触感，输入框上方展示来新消息提示；已结账/清台等关闭会话后输入区收起、只读展示。
- **图片**：发送前在端内压缩（最长边 1600 / JPEG 0.78，超过 5MB 再降 1200 / 0.62）→ multipart `POST /chat/guest/media`（`sessionId` + `file`）→ `POST /chat/guest/messages`（`kind=IMAGE` + `mediaId`）；点开全屏预览，长按气泡菜单或预览页可「保存到手机相册」（申请相册写入权限，带鉴权头下载后写入，系统能力保存服务端图片）。
- **实时**：`GuestChatRealtimeBridge` 挂在已登录区布局，订阅 `store:guest-chat:message` / `store:guest-chat:closed` 更新 overview 与消息缓存；`connectStaffSocket` 已改为多订阅引用计数，首页群聊与顾客接待可同时在线，任一卸载不会断开另一条。
- **权限**：仅本店在职员工可读写（总部 / 财务 / 跨店不提供入口，深链显示无权限提示）；`!scope.enabled` 时不发请求。当前仓库 `packages/shared` 与 `apps/api` 的 `/chat/guest/*` 尚未落地，`availability.ts` 已登记 `guestChat`（app ready / backend missing）；联调时重点核对 `senderEmployeeId`、上传字段与关闭事件 payload。
- **存储与清空（2026-12-22 更新）**：顾客接待聊天信息**不入库**——服务端消息/媒体元数据/已读水位仅驻留 API 进程内存（不新增 DB 表/迁移），图片仅当天临时文件；**每日 `Asia/Shanghai` 02:00 全量清空**（API 重启也自然清空），不提供跨日历史。App 不写持久缓存，线程列表/对话页明示「聊天记录仅当日保留，每日 02:00 自动清空」；overview 与单桌 messages 均 30 秒兜底轮询，清空后服务端返回空页时自动清理本地 `older` 缓存并回到空态。

## 已知坑位（改构建配置前必读）

完整清单见设计文档 §11。最高频的四条：

1. **pnpm 传递依赖解析**：`@expo/metro-runtime`、`react-native-css-interop` 必须在 `package.json` 显式声明，且 `react-native-css-interop` 版本要与 nativewind 依赖的版本**严格一致**（现为 0.2.7）。
2. **不要开 `resolver.disableHierarchicalLookup`**：会让上述传递依赖彻底解析不到。
3. **`.js` 说明符兜底**：`packages/shared` 内部用 NodeNext 的 `.js` 后缀，Metro 不会映射到 `.ts`，靠 `metro.config.js` 的 `resolveRequest` 兜底。
4. **原生 header 只吃十六进制**：全栈 `headerShown: false`，标题栏用自绘 `ScreenHeader`，否则暗色模式会出现亮色标题栏。

## 验证基线

改依赖或 Metro / Babel 配置后必须重跑：

```bash
npx tsc --noEmit
npx expo export --platform ios --output-dir dist
npx expo export --platform android --output-dir dist
```
