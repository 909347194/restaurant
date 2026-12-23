/**
 * 打印链路契约（前后端单一事实源）。
 * 架构依据：《系统架构设计》§7.1 打印链路 / §7.2 实时推送。
 *
 * 本文件并存两层口径，分别服务两个操作面，互不覆盖：
 * - 【任务层 / 云端权威 + 店外管理端】PRINT_TASK_*：状态机含 UNKNOWN，
 *   发出前失败可自动重试（回 PENDING）；数据已发出后无回执只能转 UNKNOWN，
 *   禁止自动重试——热敏打印非 exactly-once，重投即重复出纸；结果未知由管理端人工确认后补打新任务。
 * - 【执行层 / 店内 desktop 打印桥】PRINT_JOB_* / PRINT_DEVICE_* / PRINT_API_PATHS：
 *   门店设备的角色、传输、状态、心跳、补拉与回执路径，是任务在门店侧的落地视图。
 *
 * 两套建模指向同一条打印链路：任务层是云端权威，执行层是门店视图；
 * 迁移方向是执行层对齐任务层的状态语义（UNKNOWN 取代 DEAD，回执区分发出前/后）。
 */

// ==================== 任务层：云端权威 + 店外管理端 ====================

/** 打印任务状态 */
export const PRINT_TASK_STATUS = Object.freeze({
  /** 待下发（业务事件创建 / 发出前失败回退 / 补打新建） */
  PENDING: "PENDING",
  /** 已下发给门店，等待出纸回执 */
  SENT: "SENT",
  /** 已收到出纸回执（终态） */
  PRINTED: "PRINTED",
  /** 结果未知：数据已发出但无回执（终态，禁止自动重试，待人工确认） */
  UNKNOWN: "UNKNOWN",
  /** 失败待处理：重试耗尽或人工判定未出纸（终态，只能人工补打） */
  FAILED: "FAILED",
} as const);
export type PrintTaskStatus = (typeof PRINT_TASK_STATUS)[keyof typeof PRINT_TASK_STATUS];

/** 终态集合：这些状态不再被后台自动推进 */
export const PRINT_TASK_TERMINAL_STATUSES: readonly PrintTaskStatus[] = Object.freeze([
  PRINT_TASK_STATUS.PRINTED,
  PRINT_TASK_STATUS.UNKNOWN,
  PRINT_TASK_STATUS.FAILED,
]);

/** 状态合法流转表（单一事实源）：service 校验与测试共用，杜绝各处硬编码。 */
export const PRINT_TASK_TRANSITIONS: Readonly<Record<PrintTaskStatus, readonly PrintTaskStatus[]>> =
  Object.freeze({
    PENDING: [PRINT_TASK_STATUS.SENT],
    SENT: [
      PRINT_TASK_STATUS.PRINTED,
      PRINT_TASK_STATUS.PENDING, // 发出前失败回退重试
      PRINT_TASK_STATUS.UNKNOWN, // 无回执超时
      PRINT_TASK_STATUS.FAILED, // 失败（如客户端明确报失败且不再重试）
    ],
    PRINTED: [],
    UNKNOWN: [PRINT_TASK_STATUS.PRINTED, PRINT_TASK_STATUS.FAILED], // 仅人工确认
    FAILED: [],
  });

export function canTransitionPrintTask(from: PrintTaskStatus, to: PrintTaskStatus): boolean {
  return (PRINT_TASK_TRANSITIONS[from] ?? []).includes(to);
}

/** 状态中文名（管理端展示统一口径） */
export const PRINT_TASK_STATUS_LABELS: Readonly<Record<PrintTaskStatus, string>> = Object.freeze({
  PENDING: "待下发",
  SENT: "已下发",
  PRINTED: "已打印",
  UNKNOWN: "结果未知",
  FAILED: "失败待处理",
});

/** 打印设备类型 */
export const PRINT_PRINTER_KIND = Object.freeze({
  FRONT: "FRONT",
  KITCHEN: "KITCHEN",
  LABEL: "LABEL",
} as const);
export type PrintPrinterKind = (typeof PRINT_PRINTER_KIND)[keyof typeof PRINT_PRINTER_KIND];
export const PRINT_PRINTER_KIND_LABELS: Readonly<Record<PrintPrinterKind, string>> = Object.freeze({
  FRONT: "前台小票机",
  KITCHEN: "后厨厨单",
  LABEL: "标签机",
});

/** 打印设备状态 */
export const PRINT_PRINTER_STATUS = Object.freeze({
  ENABLED: "ENABLED",
  DISABLED: "DISABLED",
} as const);
export type PrintPrinterStatus = (typeof PRINT_PRINTER_STATUS)[keyof typeof PRINT_PRINTER_STATUS];

/** 业务单据类型：打印任务由哪类业务事件触发 */
export const PRINT_BIZ_TYPE = Object.freeze({
  RECEIPT: "RECEIPT",
  KITCHEN: "KITCHEN",
  /** 加菜单：同一桌台会话的第二单起（加菜）走独立模板，落单/收款时触发 */
  ADD: "ADD",
  /** 退菜单：未收款订单行级划菜时发往后厨档口，通知停做/退菜 */
  VOID: "VOID",
  /** 预结单：未收款订单的预结/对账单，手动打印，只打前台小票机 */
  PRECHECK: "PRECHECK",
  /** 压桌单：堂食落单时打在桌台旁的菜品核对单（前台机），不显示金额 */
  TABLE: "TABLE",
  REFUND: "REFUND",
  SHIFT: "SHIFT",
  OTHER: "OTHER",
} as const);
export type PrintBizType = (typeof PRINT_BIZ_TYPE)[keyof typeof PRINT_BIZ_TYPE];
export const PRINT_BIZ_TYPE_LABELS: Readonly<Record<PrintBizType, string>> = Object.freeze({
  RECEIPT: "结账单",
  KITCHEN: "后厨单",
  ADD: "加菜单",
  VOID: "退菜单",
  PRECHECK: "预结单",
  TABLE: "压桌单",
  REFUND: "退款单",
  SHIFT: "交班单",
  OTHER: "其他",
});

/** 打印模板 ID：云端只下发 ID + 业务数据，渲染在门店端同源完成（desktop print-bridge/templates.ts） */
export const PRINT_TEMPLATE_IDS = Object.freeze({
  RECEIPT: "receipt-default",
  KITCHEN: "kitchen-default",
  ADD: "add-default",
  VOID: "void-default",
  PRECHECK: "precheck-default",
  TABLE: "table-default",
  REFUND: "refund-default",
  SHIFT: "shift-default",
} as const);
export type PrintTemplateId = (typeof PRINT_TEMPLATE_IDS)[keyof typeof PRINT_TEMPLATE_IDS];

/**
 * 业务事件 → 打印路由（单一事实源）：该事件用哪类门店设备、哪张模板。
 * 未登记的类型（OTHER）不自动建单，只能由管理端人工创建/补打。
 */
export const PRINT_BIZ_ROUTING: Readonly<
  Partial<Record<PrintBizType, { printerKind: PrintPrinterKind; templateId: string }>>
> = Object.freeze({
  [PRINT_BIZ_TYPE.RECEIPT]: {
    printerKind: PRINT_PRINTER_KIND.FRONT,
    templateId: PRINT_TEMPLATE_IDS.RECEIPT,
  },
  [PRINT_BIZ_TYPE.KITCHEN]: {
    printerKind: PRINT_PRINTER_KIND.KITCHEN,
    templateId: PRINT_TEMPLATE_IDS.KITCHEN,
  },
  [PRINT_BIZ_TYPE.ADD]: {
    printerKind: PRINT_PRINTER_KIND.KITCHEN,
    templateId: PRINT_TEMPLATE_IDS.ADD,
  },
  // 退菜单发往被退菜品所属后厨档口（按分厨路由解析），未配置分厨时走默认后厨机
  [PRINT_BIZ_TYPE.VOID]: {
    printerKind: PRINT_PRINTER_KIND.KITCHEN,
    templateId: PRINT_TEMPLATE_IDS.VOID,
  },
  [PRINT_BIZ_TYPE.PRECHECK]: {
    printerKind: PRINT_PRINTER_KIND.FRONT,
    templateId: PRINT_TEMPLATE_IDS.PRECHECK,
  },
  // 压桌单：堂食落单时给桌台/前厅的菜品核对单，只打前台小票机
  [PRINT_BIZ_TYPE.TABLE]: {
    printerKind: PRINT_PRINTER_KIND.FRONT,
    templateId: PRINT_TEMPLATE_IDS.TABLE,
  },
  [PRINT_BIZ_TYPE.REFUND]: {
    printerKind: PRINT_PRINTER_KIND.FRONT,
    templateId: PRINT_TEMPLATE_IDS.REFUND,
  },
  // 交班单打在前台小票机：交班发生在收银台，且后厨机只出厨单
  [PRINT_BIZ_TYPE.SHIFT]: {
    printerKind: PRINT_PRINTER_KIND.FRONT,
    templateId: PRINT_TEMPLATE_IDS.SHIFT,
  },
});

/**
 * 门店级「出单时机」开关：后厨单（KITCHEN）何时下发打印。
 * - ON_ORDER：落单即出后厨单——正餐「先吃后付」场景，下单后厨立刻开工，加菜即出加菜单；
 * - ON_PAY：收款后才出后厨单——快餐/茶饮「先付后吃」场景，避免未收款先出餐、取消单残留。
 * 结账单（RECEIPT）不受此开关影响，恒在收款成功时出；退款单（REFUND）恒在售后登记时出。
 */
export const KITCHEN_PRINT_TIMINGS = ["ON_ORDER", "ON_PAY"] as const;
export type KitchenPrintTiming = (typeof KITCHEN_PRINT_TIMINGS)[number];

export const KITCHEN_PRINT_TIMING_LABELS: Readonly<Record<KitchenPrintTiming, string>> =
  Object.freeze({
    ON_ORDER: "落单即出后厨单",
    ON_PAY: "收款后出后厨单",
  });

export const KITCHEN_PRINT_TIMING_HINTS: Readonly<Record<KitchenPrintTiming, string>> =
  Object.freeze({
    ON_ORDER: "正餐先吃后付：下单后厨立即出单，加菜即出加菜单；收款时只出结账单。",
    ON_PAY: "快餐/茶饮先付后吃：落单不出纸，收款成功时同时出后厨单与结账单。",
  });

/** 新建门店/历史门店的默认出单时机：落单即出后厨单（与迁移 0024 的 DEFAULT 一致） */
export const DEFAULT_KITCHEN_PRINT_TIMING: KitchenPrintTiming = "ON_ORDER";

/** 门店回执结果：L2 之前失败可重试；L2 之后无回执只能 UNKNOWN。 */
export const PRINT_ACK_RESULT = Object.freeze({
  /** 已出纸成功 */
  PRINTED: "PRINTED",
  /** 数据交给打印机之前失败（open 失败/离线/缺纸）——可自动重试 */
  FAILED_BEFORE_PRINT: "FAILED_BEFORE_PRINT",
  /** 数据已发出但无法确认是否出纸——禁止自动重试 */
  UNKNOWN_AFTER_SEND: "UNKNOWN_AFTER_SEND",
} as const);
export type PrintAckResult = (typeof PRINT_ACK_RESULT)[keyof typeof PRINT_ACK_RESULT];

/** 自动重试上限：发出前失败累计到上限转 FAILED，交人工处理 */
export const PRINT_MAX_AUTO_RETRY = 3;

/** SENT 多久没收到回执转 UNKNOWN（毫秒）：默认 60 秒 */
export const PRINT_ACK_TIMEOUT_MS = 60_000;

/** 人工确认决策 */
export const PRINT_RESOLVE_DECISION = Object.freeze({
  PRINTED: "PRINTED",
  FAILED: "FAILED",
} as const);
export type PrintResolveDecision =
  (typeof PRINT_RESOLVE_DECISION)[keyof typeof PRINT_RESOLVE_DECISION];

/** 管理端口径说明：与门店打印职责边界一次性讲清 */
export const PRINT_SCOPE_NOTE =
  "打印任务由云端统一生成并下发，门店桌面端执行并回执；管理后台只做设备配置、异常确认与补打审批，不直连门店硬件。" +
  "数据交给打印机之前失败可自动重试，发出后无回执一律标记结果未知、禁止自动重试，须人工确认后补打。";

/**
 * 打印内容（小票模板）配置：门店级、云端保存、随打印任务载荷下发（`payload.printSettings`）。
 * 任务入队时快照进 payload：改配置只影响之后新建的任务，已入队/补打任务按原快照出纸，可追溯。
 * 口径：字段为空字符串 = 不打印该栏；未配置过该门店时用下面的默认值。
 */
export const PRINT_COPIES_MIN = 1;
export const PRINT_COPIES_MAX = 3;
export const PRINT_CONTENT_DEFAULTS = Object.freeze({
  /** 抬头附注：显示在门店名下方（地址 / 订餐电话等），可换行，最多 2 行展示 */
  headerNote: "",
  /** 结账单页脚（为空则不打印页脚文案） */
  receiptFooter: "谢谢惠顾，欢迎再次光临",
  /** 后厨单页脚（为空则不打印页脚文案） */
  kitchenFooter: "请尽快出餐",
  /** 结账单打印份数（1-3） */
  receiptCopies: 1,
  /** 后厨单打印份数（1-3） */
  kitchenCopies: 1,
  /** 加菜单开关：开启时同一会话第二单起打「加菜单」模板；关闭则仍按普通后厨单出纸（不静默漏单） */
  addTicketEnabled: true,
  /** 退菜单开关：开启时划菜同步打印退菜单到后厨档口；关闭则不打印 */
  voidTicketEnabled: true,
  /** 预结单开关：开启时允许收银台打印未收款订单的预结单；关闭则拒绝打印 */
  precheckEnabled: true,
  /** 压桌单开关：开启时堂食落单打「压桌单」（前台机，菜品核对用）；关闭则不打印 */
  tableTicketEnabled: true,
});
export interface PrintContentSettings {
  headerNote: string;
  receiptFooter: string;
  kitchenFooter: string;
  receiptCopies: number;
  kitchenCopies: number;
  addTicketEnabled: boolean;
  voidTicketEnabled: boolean;
  precheckEnabled: boolean;
  tableTicketEnabled: boolean;
}

/** 分厨路由规则范围：分类（含子分类继承）/ 单品（优先级高于分类） */
export const PRINT_ROUTING_SCOPES = ["CATEGORY", "GOODS"] as const;
export type PrintRoutingScope = (typeof PRINT_ROUTING_SCOPES)[number];
export const PRINT_ROUTING_SCOPE_LABELS: Readonly<Record<PrintRoutingScope, string>> =
  Object.freeze({
    CATEGORY: "按分类",
    GOODS: "按单品",
  });

/**
 * 任务层 Socket.IO 事件名定义在 constants/socket.ts（SOCKET_EVENTS / SOCKET_CLIENT_EVENTS），
 * 门店 Room 与 printClientRoom 同在 socket.ts，避免重复导出。本文件不再定义任务层事件名。
 */

// ==================== 执行层：店内 desktop 打印桥 ====================

/** 打印机角色（路由用）：后厨单 / 顾客小票 / 交班单 */
export const PRINT_DEVICE_ROLES = ["KOT", "RECEIPT", "SHIFT"] as const;
export type PrintDeviceRole = (typeof PRINT_DEVICE_ROLES)[number];

export const PRINT_DEVICE_ROLE_LABELS: Record<PrintDeviceRole, string> = {
  KOT: "后厨单",
  RECEIPT: "顾客小票",
  SHIFT: "交班单",
};

/** 打印传输方式：网口（TCP 9100）/ USB / 串口 */
export const PRINT_TRANSPORTS = ["USB", "NETWORK", "SERIAL"] as const;
export type PrintTransport = (typeof PRINT_TRANSPORTS)[number];

export const PRINT_TRANSPORT_LABELS: Record<PrintTransport, string> = {
  NETWORK: "网口",
  USB: "USB",
  SERIAL: "串口",
};

/** 设备在线状态：前台可预警「后厨机缺纸」 */
export const PRINT_DEVICE_STATUSES = ["ONLINE", "OFFLINE", "NO_PAPER", "ERROR"] as const;
export type PrintDeviceStatus = (typeof PRINT_DEVICE_STATUSES)[number];

export const PRINT_DEVICE_STATUS_LABELS: Record<PrintDeviceStatus, string> = {
  ONLINE: "在线",
  OFFLINE: "离线",
  NO_PAPER: "缺纸",
  ERROR: "异常",
};

/** 打印任务类型（单据双链路：后厨单不打金额、小票含金额与收款审计） */
export const PRINT_JOB_TYPES = ["KOT", "RECEIPT", "SHIFT_REPORT"] as const;
export type PrintJobType = (typeof PRINT_JOB_TYPES)[number];

export const PRINT_JOB_TYPE_LABELS: Record<PrintJobType, string> = {
  KOT: "后厨单",
  RECEIPT: "顾客小票",
  SHIFT_REPORT: "交班单",
};

/** 任务关联业务单据类型 */
export const PRINT_JOB_REF_TYPES = ["ORDER", "CASH_SHIFT_REPORT"] as const;
export type PrintJobRefType = (typeof PRINT_JOB_REF_TYPES)[number];

/**
 * 门店执行面任务状态（desktop 打印桥视角）。
 * 注意：任务层以 PRINT_TASK_STATUS 为云端权威；DEAD 仅为旧执行面本地概念，
 * 迁移后「无回执」应在任务层转 UNKNOWN 交人工确认，禁止在门店侧自动重投。
 */
export const PRINT_JOB_STATUSES = ["PENDING", "SENT", "PRINTED", "FAILED", "DEAD"] as const;
export type PrintJobStatus = (typeof PRINT_JOB_STATUSES)[number];

export const PRINT_JOB_STATUS_LABELS: Record<PrintJobStatus, string> = {
  PENDING: "待发送",
  SENT: "已发送",
  PRINTED: "已打印",
  FAILED: "失败待重试",
  DEAD: "死信",
};

/** 纸宽档位（58mm / 80mm 热敏） */
export const PRINT_PAPER_WIDTHS = [58, 80] as const;
export type PrintPaperWidth = (typeof PRINT_PAPER_WIDTHS)[number];

/** 打印文本编码：中文热敏机实测走 GB18030（S4 验收项） */
export const PRINT_DEFAULT_ENCODING = "gb18030";

/** 重试策略：指数退避、有上限，超限转 DEAD 人工告警（门店执行面本地视图） */
export const PRINT_RETRY_POLICY = {
  /** 单任务最大尝试次数 */
  maxAttempts: 5,
  /** 首次退避间隔（毫秒） */
  baseDelayMs: 1_000,
  /** 退避上限（毫秒） */
  maxDelayMs: 30_000,
} as const;

/** 设备心跳周期（毫秒） */
export const PRINT_HEARTBEAT_INTERVAL_MS = 30_000;

/** 执行面 Socket.IO 事件名：设备凭证握手入 store:{storeId} 房间，服务端推 print:job，客户端回 print:ack */
export const PRINT_SOCKET_EVENTS = {
  JOB: "print:job",
  ACK: "print:ack",
} as const;

/** 设备凭证认证头（设备身份，非员工 JWT；服务端注册时一次性下发，客户端加密落盘） */
export const PRINT_DEVICE_AUTH_HEADERS = {
  id: "x-device-id",
  secret: "x-device-secret",
} as const;

/** 打印桥 API 路径（挂在 /api/v1 下） */
export const PRINT_API_PATHS = {
  heartbeat: (deviceId: string) => `/print/devices/${deviceId}/heartbeat`,
  pendingJobs: "/print/jobs/pending",
  ack: (jobId: string) => `/print/jobs/${jobId}/ack`,
  reprint: (jobId: string) => `/print/jobs/${jobId}/reprint`,
  jobs: "/print/jobs",
} as const;
