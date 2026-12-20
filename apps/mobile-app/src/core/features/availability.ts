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
  | "schedule"
  | "shiftRequest"
  | "payroll"
  | "announcement"
  | "storeChat"
  | "myProfile"
  | "posTables"
  | "posOrdering"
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
    backend: "partial",
    note: "身份/工号/角色/门店/状态取自 GET /auth/me；档案详情（身份证、工资卡、紧急联系人）后端无「本人视角」接口，仅超管可查。",
  },
  attendance: {
    label: "签到打卡",
    app: "pending",
    backend: "missing",
    note: "后端无 attendance 模块：缺签到（定位/围栏校验）、签退、补卡、日/月汇总接口。App 端已备好「考勤」页（打卡/工资两列）与 expo-location 权限文案，接口就绪即可接；当前只展示真实身份与待接入说明，不造假打卡记录。",
  },
  schedule: {
    label: "我的排班",
    app: "pending",
    backend: "missing",
    note: "后端无排班与班次表：缺 shift/schedule 表与「我的排班」读接口。",
  },
  shiftRequest: {
    label: "休息与调休安排",
    app: "pending",
    backend: "missing",
    note: "厨师长安排后厨休息属于排班写操作，依赖排班模型与审批流，二者均未落地。",
  },
  payroll: {
    label: "工资",
    app: "pending",
    backend: "partial",
    note: "后端只有 /finance/payroll（财务核算视角，含全员薪资），缺「本人工资条」接口；App 端不能直接复用财务接口，否则等于把全店工资暴露给个人。",
  },
  announcement: {
    label: "公告",
    app: "pending",
    backend: "missing",
    note: "后端无公告/通知表与已读回执接口。",
  },
  storeChat: {
    label: "门店群",
    app: "ready",
    backend: "ready",
    note: "对讲机式全员群已上线：按门店自动派生（无群表/成员表），GET /chat/store、GET/POST /chat/messages + Socket STORE_CHAT_MESSAGE 实时直达，消息落库 store_chat_messages。底部「门店」Tab 直达。",
  },
  posTables: {
    label: "桌台与桌态",
    app: "ready",
    backend: "ready",
    note: "「门店」现场大盘已上线（GET /store/stores/:id/tables + GET /table-sessions）：空桌/在吃/待清/累计消费/未收金额，30 秒自动刷新；开台/代客加菜/移动结账等写操作留给后续里程碑，页内已标明。",
  },
  posOrdering: {
    label: "代客点单",
    app: "pending",
    backend: "ready",
    note: "接口已就绪（门店菜品 + POST /orders）。UI 复用顾客点单的菜单与购物车组件，不另做一套。",
  },
  posCheckout: {
    label: "移动结账",
    app: "pending",
    backend: "ready",
    note: "接口已就绪（POST /orders/:id/pay、cash-shifts）。需接入经理 PIN 双人复核分支后再开放。",
  },
  ordering: {
    label: "顾客点单",
    app: "ready",
    backend: "ready",
    note: "App 端是 web-consumer 的 WebView 壳：原生扫码 → 同源校验 → 加载点单页（唯一 UI）；游客令牌留在 WebView 内，与员工令牌隔离。",
  },
  salesReport: {
    label: "经营数据",
    app: "pending",
    backend: "ready",
    note: "接口已就绪（/reports/sales，门店管理层按数据范围可见），App 端图表待实现。",
  },
};

export function featureState(key: FeatureKey): FeatureState {
  return FEATURES[key];
}
