# apps/mobile-app · 门店宝（员工移动端）

React Native 0.88 + Expo SDK 58（托管工作流）+ expo-router + NativeWind v4 + React Native Reusables。
一套代码出 iOS / Android，EAS Build 云端出包。服务对象是**全体员工**：员工自助（签到、排班、工资、公告）+ 管理层动作（考勤、排班、沟通）+ 店内移动作业（代客点单、结账）。

设计与决策理由见 [`docs/design/2026-12-20-移动APP工程结构与信息架构设计.md`](../../docs/design/2026-12-20-移动APP工程结构与信息架构设计.md)。

## 快速开始

```bash
# 仓库根目录，首次
pnpm install

cd apps/mobile-app
cp .env.example .env.local     # 按需改 EXPO_PUBLIC_API_URL / EXPO_PUBLIC_SOCKET_URL / EXPO_PUBLIC_CONSUMER_APP_URL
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
- **点单页地址**：`EXPO_PUBLIC_CONSUMER_APP_URL` 指向 web-consumer 根地址（dev 默认 `http://localhost:5175`，**须与 API 的 `CONSUMER_APP_BASE_URL` 同源**——后端签发的桌码 `scanUrl` 用它，写成 `127.0.0.1` 会被同源校验判成外站码）；preview / production 缺失同样抛错。顾客点单模式是 web-consumer 的 WebView 壳（原生扫码 → 同源校验 → 加载点单页），App 内不复制第二套点单 UI，详见设计文档 §9；部署前提见 §9.6，跨端联动见 §13。
- **`EAS_PROJECT_ID`**：`eas init` 后经环境变量注入，不进仓库。
- 运行时配置统一从 `Constants.expoConfig.extra` 读，由 `src/core/config/env.ts` 用 Zod 校验；`process.env` 在 RN 里只有 `EXPO_PUBLIC_*` 静态字面量会被内联，别用它做动态判断。

| 命令 | 说明 |
| --- | --- |
| `pnpm eas:dev` | development profile（dev client + APK，channel development） |
| `pnpm eas:preview` | preview profile（内测 APK） |
| `pnpm eas:prod` | production profile（autoIncrement） |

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
