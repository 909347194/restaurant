/**
 * 能力可用性登记表（App 端唯一事实源）。
 *
 * 起因：这套 App 的 12 个页面里，只有一部分后端接口已经落地。若不集中登记，
 * 就会出现「一个页面里有真数据、旁边一个页面里是假数据」——假数据比空页面更坏，
 * 因为它会让门店按错误信息做决定（例如看到一个不存在的签到记录）。
 *
 * 因此每个能力都必须如实标注两件事：
 * - app：App 端有没有可用 UI；
 * - backend：后端有没有对应接口（ready / partial / missing）与缺什么。
 * 未就绪的页面统一渲染「待接入」占位，并把这个说明直接展示给使用者与研发。
 */
export type FeatureKey =
  | "attendance"
  | "attendanceManage"
  | "schedule"
  | "shiftRequest"
  | "payroll"
  | "announcement"
  | "storeChat"
  | "guestChat"
  | "notifications"
  | "myProfile"
  | "posTables"
  | "posOrdering"
  | "posDineInEntry"
  | "posTakeoutEntry"
  | "posCheckout"
  | "ordering"
  | "salesReport";

export interface FeatureState {
  label: string;
  app: "ready" | "pending";
  backend: "ready" | "partial" | "missing";
  /** 缺什么、卡在哪，写给下一个接手的人看 */
  note: string;
}

export const FEATURES: Record<FeatureKey, FeatureState> = {
  myProfile: {
    label: "个人信息",
    app: "ready",
    backend: "ready",
    note: "身份卡取自 GET /auth/me；完整本人档案（联系方式、证件、紧急联系人、薪酬与发卡）在「我 → 我的档案」只读页，走 GET /employees/me 本人视角（零参数只看自己；证件号/工资卡号/月薪默认打码，点页头眼睛显示）。",
  },
  attendance: {
    label: "签到打卡",
    app: "ready",
    backend: "ready",
    note: "打卡已上线（标准版）：**任意门店**100 米内都能签到/签退（借调、跨店支援照常记录，记录归属就近那家门店，今日卡会同时显示打卡门店与所属门店）；expo-location 高精度定位，权限被拒给「去系统设置」引导；时间只认服务端、员工不可改、不能自助补卡；迟到 = 上班卡晚于班次开始 + 5 分钟宽限，早退 = 下班卡早于班次结束 − 宽限，缺卡 = 有排班且班次已过仍无下班卡（读取时推导，不靠定时任务）。接口 GET /attendance/me/today、GET /attendance/me/records?from&to、POST /attendance/clock-in|clock-out。门店位置由管理端「组织与门店」地图选点录入（管理员现场用「用当前定位」落点，围栏 100 米同步可视化）；全公司都没有门店坐标时不做距离校验并在页面明说（不假装通过）。管理端补卡/复核/工时统计已上线在「考勤管理」页（工作台入口，attendance:manage）。缺：两头班分段刷卡（未做，不造假）。",
  },
  attendanceManage: {
    label: "考勤管理",
    app: "ready",
    backend: "ready",
    note: "考勤管理已上线（工作台入口：attendance:read 看板/工时汇总 + attendance:manage 补卡/复核，两枚码都只授店长/经理/厨师长，副厨师长继承，读/写正交；2026-12-22 起考勤由门店管理——总部当前不持考勤权限，管理端按职能负责，待未来总部人事职能落地再授 attendance:read）：区间快捷（近 7 天/近 14 天/本月/上月，后端上限 62 天）；「工时汇总」GET /attendance/manage/summary 按人看应出勤/实出勤/迟到早退次数与分钟/缺卡/工时；「每日看板」GET /attendance/manage/board 按人逐日看状态与打卡时间，缺卡/整天无记录可「补卡」POST /attendance/manage/patch（HH:mm + 原因必填，按 +08:00 换算提交），未排班/休息日/缺卡/未做距离校验等异常记录可「复核」POST /attendance/manage/review。数据范围由后端按登录者收口；自己打卡与月历仍在「考勤」Tab。",
  },
  schedule: {
    label: "我的排班",
    app: "ready",
    backend: "ready",
    note: "我的排班已上线：只有上班/休息两种状态，休息分半天或全天。自绘月历（上班=班 / 休上午=休上 / 休下午=休下 / 休全天=休 标在日期下方，周一开头）+ 选中日详情卡（在岗区间 + 一句话说明）+ 本月上班/休息统计（休上午·休下午按 0.5 天计）；数据 GET /schedules/my（服务端只按当前登录者查，员工只读本人排班）。在岗区间取 shared SCHEDULE_SHIFT_TEMPLATES 快照：上班 09:30–21:30、休上午=只上下午段 16:30–21:30、休下午=只上上午段 09:30–14:00。",
  },
  shiftRequest: {
    label: "排班与休息安排",
    app: "ready",
    backend: "ready",
    note: "管理者排班已上线（schedule:manage：店长/厨师长，副厨师长经继承；超管不排班——2026-12-22 收口，总部不绑定门店）：选日期 → 当天本店在职员工逐人选 上班/休上午/休下午/休全天/未 → 暂存 → 批量保存 PUT /schedules（整批事务 + 操作日志 SCHEDULE_CHANGE）。只有上班和休息两种状态：休息分半天或全天——休上午=只上下午段、休下午=只上上午段、休全天=管理者直接排休（无需审批流）；普通员工只能看本人排班。",
  },
  payroll: {
    label: "工资",
    app: "ready",
    backend: "ready",
    note: "本人工资条已上线：GET /payroll/me?month=YYYY-MM 只按当前登录者查（不接受员工参数），返回应发/扣款/实发 + 明细项 + 近 12 个有工资单的月份；查不到返回 statement=null（App 显示空态而非假数据）。管理端全员薪资仍走 /finance/payroll（payroll:read），员工端不提供任何按人查的口子。",
  },
  announcement: {
    label: "公告",
    app: "ready",
    backend: "ready",
    note: "已上线：发布走 `announcement:publish`（总部职能域 + 店长；店长在 App「工作台 → 公告 → 发布」，范围锁本店，署名+时间可追溯；总部在 web 公告管理页可全部门店/指定门店多选发布并可撤回；厨师长/员工只读）→ 员工 App 只读。首页群聊顶部悬浮条展示「当前生效」（startAt ≤ now < endAt 且未撤回）的最新一条，多条带「N 条」角标，过期服务端不再返回、悬浮条自动消失；点开详情即记已读（幂等）；工作台「公告」列表含未开始/已过期归档。",
  },
  storeChat: {
    label: "门店群",
    app: "ready",
    backend: "ready",
    note: "对讲机式全员群已上线：按门店自动派生（无群表/成员表），GET /chat/store、GET/POST /chat/messages + Socket STORE_CHAT_MESSAGE 实时直达，消息落库 store_chat_messages。未读（M7）：GET /chat/unread 与 POST /chat/read 按「上次已读时间」现算（store_chat_read_states 一人一店一行，自己的消息不算未读，无已读基线时不报未读）；App 首页 Tab 未读角标、停留群聊即已读并合并连发上报、停在别的 Tab 时新消息轻触感提示。群聊消息本身不单独推送（高频社交消息留 v2，需 @我/免打扰规则）；排班/考勤/公告的业务通知走通知中心 + Expo 远程推送（见 notifications）。",
  },
  guestChat: {
    label: "顾客接待",
    app: "ready",
    backend: "ready",
    note: "前后端已完成：门店页「现场 / 顾客」两列，顾客列展示本店活跃桌台与门店咨询（在店/门店咨询筛选，GET /chat/guest/overview）；单桌与咨询对话支持文本、图片（拍照/相册，上传压缩）、引用回复、快捷短语、乐观发送/失败重试与长按保存相册；进入标已读（POST /chat/guest/read 或咨询 read），Socket 监听 store:guest-chat:message / store:guest-chat:closed 与 store:inquiry-chat:message。仅本店在职员工可读写；总部、财务、跨店 403/404；关闭会话或门店关闭咨询开关后只读。存储口径（2026-12-29 对齐）：聊天信息存 Redis（scope=TABLE 为桌台聊天，scope=STORE 为联系门店咨询，互不串用；不新增业务表），30 天滑动 TTL，每日 04:00 sweep 清理过期/已关闭线程；图片落 uploads/guest-chat 并受媒体配额与磁盘水位保护；overview 与消息页 30 秒兜底轮询。新消息/员工回复会触发 Expo 推送（桌聊与咨询分别走独立深链 /guest-chat/:id、/guest-chat-inquiry/:id，咨询 10 秒合并 + 2 分钟升级提醒 + 单店推送预算）。后端模块 apps/api/src/modules/guest-chat 与 store-inquiry：顾客 /api/v1/consumer/chat/*、/api/v1/consumer/store-chat/*，员工 /api/v1/chat/guest/*、/api/v1/chat/guest/inquiry/*；上传 multipart 字段 sessionId + file，关闭/发送冲突返回 409（GUEST_CHAT_SESSION_CLOSED，客户端兼容 TABLE_SESSION_CLOSED 兜底）。",
  },
  notifications: {
    label: "通知中心",
    app: "ready",
    backend: "ready",
    note: "通知触达 v1（2026-12-22）：站内通知表 notifications + 设备令牌表 device_tokens（迁移 0053）；接口 GET /notifications（最近 50 条 + 未读数）、GET /notifications/unread-count、POST /notifications/:id/read、POST /notifications/read-all、POST/DELETE /notifications/device-tokens。触发点只推与我相关的业务变动：排班改动、补卡、复核、立即生效的公告（操作者本人不通知自己）。App：群聊页头铃铛（未读角标 30s 轮询 + 回前台刷新）→ /notifications 通知中心（今天/昨天/更早分组、乐观已读、点开按 data.route 白名单跳转）；登录后上报 ExpoPushToken、退出前注销。远程推送需 EXPO_PUSH_ENABLED=true + 服务端配置 Expo 凭证 + Dev Build/正式包（EAS_PROJECT_ID）；Expo Go / Web / 未配置时安全跳过，仅站内通知。",
  },
  posTables: {
    label: "桌台与桌态",
    app: "ready",
    backend: "ready",
    note: "「门店」现场大盘 + 桌台详情浮层已上线（只读查看 + 前厅上菜）：大盘读 GET /store/stores/:id/tables 与 GET /table-sessions，实时推送兜底 60 秒 / 断线 15 秒刷新；点桌卡看桌况、账单与已点菜单，前厅员工可逐道勾选/全部上齐（PATCH /table-sessions/:id/served-items）；空闲桌详情可直接「去点单」并预选该桌。开台/代客点单走「点单」Tab，收款、结账、清台仍在桌面收银台。",
  },
  posOrdering: {
    label: "代客点单",
    app: "ready",
    backend: "ready",
    note: "两条链路都已上线（2026-12-21）。堂食：选桌/开台 → POST /table-sessions/:id/entry-ticket 换一次性 ticket → WebView 打开 H5 /entry 换顾客凭证 → 同一套菜单/购物车/下单（source=STAFF、created_by=代客员工）。打包外带：App 原生极简快单，直接走员工 POST /orders（dineType=TAKEOUT，无需桌会话），提交后可直接收款（POST /orders/:id/pay），零后端改动。",
  },
  posDineInEntry: {
    label: "堂食点单入口",
    app: "ready",
    backend: "ready",
    note: "已上线（2026-12-21）：点单 Tab「堂食点单」→ 选桌浮层（用餐中直接点单 / 空闲桌填人数开台后点单 / 待清台先清台）→ POST /table-sessions/:id/entry-ticket 换一次性 ticket（120 秒）→ WebView 打开 H5 /entry?ticket=… 换顾客凭证后直进 /s/:sessionId/menu。员工令牌不进 WebView；已结账待清台返回 409 提示先重新开台。",
  },
  posTakeoutEntry: {
    label: "打包外带",
    app: "ready",
    backend: "ready",
    note: "已上线（2026-12-21，App 原生极简快单，不走 H5）：点单 Tab「打包外带」→ 在售固定价菜品（含规格单选、选项单选/多选与必选校验，与后端 createOrderInTx 同口径）→ 提交 POST /orders（dineType=TAKEOUT、不挂桌会话，后厨打印/日结口径不变）→ 可立即收款（复用 PayOrderSheet）；未收款的外带单在页头「待收款外带单」继续收（GET /orders?status=CREATED 过滤 dineType=TAKEOUT）。已知收窄：称重菜不做（请收银台开单）；无外带取餐号/叫号。",
  },
  posCheckout: {
    label: "移动结账（预留）",
    app: "pending",
    backend: "ready",
    note: "当前未接入 App：门店现场保持只读，收款 / 结账 / 清台在桌面收银台完成（避免两套账务入口）。后端收款、结账接口与 pos:cashier:write 权限口径已具备；未来开放移动结账时再启用工作台入口与桌台详情收款动作，不在当前版本放空入口。",
  },
  ordering: {
    label: "顾客点单",
    app: "ready",
    backend: "ready",
    note: "App 端是 web-consumer 的 WebView 壳：原生扫码 → 同源校验 → 加载点单页（唯一 UI）；游客令牌留在 WebView 内，与员工令牌隔离。",
  },
  salesReport: {
    label: "经营数据",
    app: "ready",
    backend: "ready",
    note: "App 经营数据页已上线（只读）：GET /reports/sales 按 report:sales:read + 组织子树范围过滤，支持近 7 天/近 30 天/本月/上月快捷区间；展示净销售额（已扣退款与折扣）与原始流水、订单数、客单价，自绘柱状趋势图（默认高亮峰值日，点柱切换），多店视角追加门店对比，商品排行取前 8。无权限的角色看到明确的「没有查看权限」而不是空表。",
  },
};

export function featureState(key: FeatureKey): FeatureState {
  return FEATURES[key];
}
