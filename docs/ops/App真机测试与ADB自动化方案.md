# App 真机测试与 ADB 自动化方案

目标：用 Android 真机验证员工 App（`apps/mobile-app`，Expo SDK 58）的页面、交互、接口与推送，支持通过 `adb` 完成点击、滑动、输入、截图、界面读取与日志检查。适用于本地开发机（Windows/macOS/Linux）与云开发机配合隧道联调。

## 1. 方案选型

| 层级 | 方案 | 用途 | 说明 |
| --- | --- | --- | --- |
| 基础 | `adb`（Android platform-tools） | 连接设备、点击/滑动/截图、`uiautomator dump`、`logcat`、拉起 App | 零额外依赖；坐标可结合界面 dump 与截图推算 |
| 可选增强 | Pinky 桌面端 + MCP | 元素清单定位、镜像、中文输入、操作留痕 | 开源工具（Apache-2.0，pre-alpha）；Android 走 adb + scrcpy，可选伴生 App；Agent 环境未注册该 MCP 时以 adb CLI 为主 |
| 备选 | Android 模拟器 / AVD | 无真机时验证 | 需要 Android SDK/AVD 与硬件虚拟化（KVM/HAXM）；无 KVM 的云主机不适用，模拟器启动慢且易 OOM，不用于本项目验收 |

常规回归直接使用 adb CLI；需要稳定元素定位、中文输入或长时间回归时再接入增强工具。

## 2. 连接 Android 真机

### 2.1 USB 调试

1. 手机/平板开启开发者选项与 USB 调试（部分品牌需同时开启「USB 调试（安全设置）」）。
2. 数据线连接电脑，手机弹窗允许 USB 调试。
3. `adb devices -l` 状态应为 `device`；`unauthorized` 表示未允许调试，`offline` 表示连接不稳定。

### 2.2 无线调试（Android 11+）

1. 手机与电脑连接同一 Wi-Fi（关闭访客隔离/VPN/AP 隔离）。
2. 手机开启开发者选项 → 无线调试。
3. 配对：
   - 命令行：`adb pair <IP>:<配对端口> <6位配对码>`，再用无线调试页面顶部的连接端口 `adb connect <IP>:<连接端口>`；
   - 或使用 Pinky 扫码/配对码连接。
4. `adb devices -l` 确认在线。

约定：配对端口与连接端口不同；重新打开配对弹窗端口与配对码会变化；断网/切 Wi-Fi/重启后可能需要重新打开无线调试；`adb mdns services` 为空不影响 `adb connect`。

## 3. 启动服务与让真机打开 App

### 3.1 服务地址

1. 启动 PostgreSQL/Redis、API（3000）、管理端（5173）、顾客 H5（5175）；App 内嵌 KDS 与代客点单 WebView 依赖管理端与 H5。
2. 真机不能访问电脑的 `127.0.0.1`，`apps/mobile-app/.env.local` 的 `EXPO_PUBLIC_*` 必须填电脑局域网 IP（或隧道地址）：

```dotenv
EXPO_PUBLIC_API_URL=http://<PC-LAN-IP>:3000/api/v1
EXPO_PUBLIC_SOCKET_URL=http://<PC-LAN-IP>:3000
EXPO_PUBLIC_CONSUMER_APP_URL=http://<PC-LAN-IP>:5175
EXPO_PUBLIC_MANAGEMENT_APP_URL=http://<PC-LAN-IP>:5173
```

- 改过 `EXPO_PUBLIC_*` 后必须重启 Metro（进入 manifest `extra` 与转换缓存 key）。
- 电脑防火墙放行 8081/3000/5173/5175；手机与电脑同网段。
- 云主机/跨网场景可用 `bash scripts/dev/expo-tunnel.sh` 自动创建 API/H5/Metro 三条隧道并生成 `exp://` 二维码；用 `--status` 查看隧道剩余时间，`--metro-only` 只重启 Metro，`--stop` 停隧道与 Metro；隧道地址变化后需重新扫码（`--clear` 仅在改依赖/原生配置后使用）。

### 3.2 打开项目

```bash
# 启动 Metro
cd apps/mobile-app && pnpm start

# 真机已装应用商店 Expo Go（SDK 58）时，通过深层链接打开
adb shell am start -a android.intent.action.VIEW -d "exp://<PC-LAN-IP>:8081"
```

也可用 Expo Go 扫描 Metro 二维码或手动输入地址。使用 Dev Build/正式 APK 时：`adb install -r <apk>` 后按包名启动（`adb shell monkey -p <package> 1`）。仅 USB/localhost 场景可 `adb reverse tcp:8081 tcp:8081`、`adb reverse tcp:3000 tcp:3000`。

## 4. adb 常用命令

```bash
# 设备信息
adb shell wm size
adb shell wm density
adb shell getprop ro.build.version.release

# 截图（证据存到本地临时目录，不提交仓库）
adb exec-out screencap -p > app-test-01.png

# 读取界面层级（React Native 以 content-desc / text 为主）
adb shell uiautomator dump /sdcard/window.xml
adb exec-out cat /sdcard/window.xml > window.xml

# 点击 / 滑动 / 返回 / 唤醒
adb shell input tap 540 1200
adb shell input swipe 900 1200 150 1200 300
adb shell input keyevent 4
adb shell input keyevent 224

# 文本输入（ASCII；中文优先用输入法或工具）
adb shell input text "hello"

# 日志（按应用进程或关键词过滤）
adb logcat -d | grep -E "ReactNativeJS|AndroidRuntime|restaurant"
adb shell pidof <package>

# 安装/启动/停止
adb install -r app-release.apk
adb shell am force-stop <package>
```

## 5. 真机回归清单

按角色与核心链路至少覆盖：

- **登录与账号**：工号密码登录、首登强制改密、错误密码/锁定提示、退出登录、通知权限与 Expo Push Token 上报（正式包）。
- **门店视角底栏**：首页/门店/点单/考勤/我；总部账号登录后底栏切为首页/门店/数据/公告/我，门店视角入口隐藏。
- **门店群聊**：文字发送、图片压缩与原图上传/保存、语音对讲（长按/上滑取消）、未读角标与进入即已读、公告悬浮条。
- **门店现场**：桌台大盘实时刷新、桌详情菜品/备注、逐道上菜与整桌确认上齐、称重菜「待称重」录入金额后应收更新、外带单详情与称重录入。
- **顾客接待**：现场/顾客切换、未读角标、单桌聊天文本/图片/引用/快捷语/失败重试、门店咨询筛选与回复、关闭会话只读。
- **后厨内嵌**：门店页后厨列打开 `/kds/entry`，免登录看到本店 KDS 且与实时更新同步。
- **点单**：堂食代客点单换票进入 H5、购物车落单、打包外带快单与立即收款、待收款外带单继续收款。
- **考勤与排班**：GPS 权限拒绝引导、任意门店 100 米内打卡/签退、我的排班月历、管理层考勤看板补卡/复核、排班批量保存。
- **个人与通知**：工资条、公告列表/详情、通知中心未读与跳转、本人档案敏感字段打码/显示。
- **经营数据**：区间切换、趋势图、多店对比、无权限提示。
- **弱网与异常**：断网重连、切后台回前台刷新、权限拒绝、令牌过期 401 处理、页面返回与草稿恢复。

每次回归记录：设备型号/Android 版本、App 版本或 Metro commit、账号、步骤、实际结果、截图/日志路径；发现问题附可复现步骤与相关接口/日志。

## 6. 常见问题排查

| 现象 | 排查方向 |
| --- | --- |
| Expo Go 扫码后无法连接 | 手机与电脑是否同一 Wi-Fi；防火墙是否放行 8081/3000/5173/5175；`EXPO_PUBLIC_*` 是否为局域网可达地址；隧道是否过期 |
| WebView 白屏/换票失败 | 顾客 H5/管理端地址是否手机可达；`EXPO_PUBLIC_CONSUMER_APP_URL` 是否与后端 `CONSUMER_APP_BASE_URL` 同源；隧道域名下 WebView Cookie 是否放行 |
| 接口请求失败 | 检查 `EXPO_PUBLIC_API_URL` 是否以 `/api/v1` 结尾；Metro 是否在改配置后重启；后端 CORS 是否允许该来源 |
| 推送未收到 | Expo Go 不支持 Android 远程推送；需 Dev Build/正式包、`EXPO_PUSH_ENABLED=true` 与服务端推送凭证 |
| 定位打卡失败 | 系统定位权限与高精度定位是否开启；是否处于门店 100 米围栏内；门店是否配置经纬度 |
| 中文输入无效 | `adb input text` 不支持中文；使用系统输入法、Pinky 或粘贴文本 |
| 无线调试断开 | 重新开启无线调试并按新端口 `adb connect`；确认同一网络与防火墙 |

## 7. 边界

- 无硬件虚拟化的云主机不运行 Android 模拟器；采用真机 + adb 方案。
- Expo Go 使用宿主 App 权限声明，无法验证自定义权限文案、原生模块与远程推送；这些需 Dev Build/正式包验证。
- 真机测试依赖可达的 API/H5/管理端地址；跨网络优先使用隧道脚本或同局域网。
