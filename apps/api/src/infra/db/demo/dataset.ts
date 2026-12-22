/**
 * 演示/联调数据集（纯数据定义，不含任何写入逻辑）。
 *
 * 定位：给移动端 App、桌面收银、Web 管理端做真机/浏览器走查时，库里必须有「像真的」数据。
 * 只属于开发与测试环境，**禁止**在生产库执行（`index.ts` 会拦 NODE_ENV=production）。
 *
 * 约定（和 `cleanup` 口径绑定，改名就会清不干净，改动前先读 `index.ts` 的 resetDemoData）：
 * - 组织单元 code 一律以 `DEMO_` 开头；
 * - 演示员工手机号一律以 `139000` 开头（真实手机号段不会被误删）；
 * - 商品/分类 code 一律以 `DEMO_` 开头；
 * - 员工工号写死，便于文档与真机输入；写完后会把序列推到最大值之后。
 */

/** 门店坐标用真实地点（WGS84），打卡围栏与地图选点才有意义 */
export interface DemoStoreSpec {
  /** 组织单元 code（DEMO_ 前缀） */
  code: string;
  orgName: string;
  name: string;
  address: string;
  phone: string;
  businessHours: string;
  latitude: string;
  longitude: string;
}

export const DEMO_REGION = {
  code: "DEMO_REGION_WH",
  name: "武汉区域（演示）",
} as const;

export const DEMO_STORES: readonly DemoStoreSpec[] = [
  {
    code: "DEMO_ST_GG",
    orgName: "武汉光谷店（演示）",
    name: "武汉光谷店（演示）",
    address: "武汉市洪山区珞喻路 726 号光谷世界城 B1",
    phone: "027-87654321",
    businessHours: "10:00-22:00",
    latitude: "30.506500",
    longitude: "114.405800",
  },
  {
    code: "DEMO_ST_JH",
    orgName: "武汉江汉路店（演示）",
    name: "武汉江汉路店（演示）",
    address: "武汉市江汉区江汉路步行街 88 号",
    phone: "027-85551234",
    businessHours: "11:00-23:00",
    latitude: "30.582000",
    longitude: "114.285600",
  },
  {
    code: "DEMO_ST_CS",
    orgName: "长沙五一店（演示）",
    name: "长沙五一店（演示）",
    address: "长沙市芙蓉区五一广场平和堂 5F",
    phone: "0731-88886666",
    businessHours: "10:30-22:30",
    latitude: "28.196000",
    longitude: "112.977000",
  },
] as const;

export interface DemoEmployeeSpec {
  /** 写死的工号：1000000000x 段，便于文档与登录 */
  employeeNo: string;
  name: string;
  phone: string;
  gender: "MALE" | "FEMALE" | "UNKNOWN";
  roles: readonly string[];
  /** 门店序号（DEMO_STORES 下标）；总部角色为 null */
  storeIndex: number | null;
  hireDate: string;
  monthlySalary: string;
  remark?: string;
}

/** 统一初始密码（演示环境；每条员工都 must_change_password=false，扫码即可登录） */
export const DEMO_PASSWORD = "Admin@123456";

export const DEMO_EMPLOYEES: readonly DemoEmployeeSpec[] = [
  // —— 总部职能线 ——
  {
    employeeNo: "10000000002",
    name: "周敏",
    phone: "13900000002",
    gender: "FEMALE",
    roles: ["FINANCE"],
    storeIndex: null,
    hireDate: "2024-03-01",
    monthlySalary: "16000.00",
    remark: "演示：总部财务（跨店只读报表 + 可发公告）",
  },
  {
    employeeNo: "10000000003",
    name: "吴磊",
    phone: "13900000003",
    gender: "MALE",
    roles: ["FINANCE"],
    storeIndex: null,
    hireDate: "2025-06-15",
    monthlySalary: "14000.00",
    remark: "演示：第二名总部财务（验证多总部职能角色并存）",
  },
  // —— 武汉光谷店 ——
  {
    employeeNo: "10000000004",
    name: "王强",
    phone: "13900000004",
    gender: "MALE",
    roles: ["STORE_MANAGER"],
    storeIndex: 0,
    hireDate: "2022-09-01",
    monthlySalary: "18000.00",
    remark: "演示：光谷店店长",
  },
  {
    employeeNo: "10000000005",
    name: "刘洋",
    phone: "13900000005",
    gender: "MALE",
    roles: ["MANAGER"],
    storeIndex: 0,
    hireDate: "2023-04-10",
    monthlySalary: "12000.00",
    remark: "演示：光谷店前厅经理",
  },
  {
    employeeNo: "10000000006",
    name: "张伟",
    phone: "13900000006",
    gender: "MALE",
    roles: ["HEAD_CHEF"],
    storeIndex: 0,
    hireDate: "2022-11-20",
    monthlySalary: "15000.00",
    remark: "演示：光谷店厨师长",
  },
  {
    employeeNo: "10000000007",
    name: "陈晨",
    phone: "13900000007",
    gender: "FEMALE",
    roles: ["DEPUTY_HEAD_CHEF"],
    storeIndex: 0,
    hireDate: "2024-02-18",
    monthlySalary: "11000.00",
    remark: "演示：光谷店副厨师长（继承厨师长权限）",
  },
  {
    employeeNo: "10000000008",
    name: "李娜",
    phone: "13900000008",
    gender: "FEMALE",
    roles: ["STAFF"],
    storeIndex: 0,
    hireDate: "2025-05-06",
    monthlySalary: "6500.00",
    remark: "演示：光谷店服务员",
  },
  {
    employeeNo: "10000000009",
    name: "赵敏",
    phone: "13900000009",
    gender: "FEMALE",
    roles: ["STAFF"],
    storeIndex: 0,
    hireDate: "2025-08-01",
    monthlySalary: "6200.00",
    remark: "演示：光谷店服务员（含迟到/缺卡样本）",
  },
  // —— 武汉江汉路店 ——
  {
    employeeNo: "10000000010",
    name: "杨帆",
    phone: "13900000010",
    gender: "MALE",
    roles: ["STORE_MANAGER"],
    storeIndex: 1,
    hireDate: "2023-01-09",
    monthlySalary: "17000.00",
    remark: "演示：江汉路店店长",
  },
  {
    employeeNo: "10000000011",
    name: "孙浩",
    phone: "13900000011",
    gender: "MALE",
    roles: ["HEAD_CHEF"],
    storeIndex: 1,
    hireDate: "2023-07-12",
    monthlySalary: "14000.00",
    remark: "演示：江汉路店厨师长",
  },
  {
    employeeNo: "10000000012",
    name: "周琳",
    phone: "13900000012",
    gender: "FEMALE",
    roles: ["STAFF"],
    storeIndex: 1,
    hireDate: "2024-10-08",
    monthlySalary: "6300.00",
    remark: "演示：江汉路店服务员",
  },
  // —— 长沙五一店 ——
  {
    employeeNo: "10000000013",
    name: "何静",
    phone: "13900000013",
    gender: "FEMALE",
    roles: ["STORE_MANAGER"],
    storeIndex: 2,
    hireDate: "2024-06-01",
    monthlySalary: "16500.00",
    remark: "演示：长沙店店长（跨城市，验证区域数据范围）",
  },
  {
    employeeNo: "10000000014",
    name: "邓超",
    phone: "13900000014",
    gender: "MALE",
    roles: ["MANAGER"],
    storeIndex: 2,
    hireDate: "2025-02-14",
    monthlySalary: "11500.00",
    remark: "演示：长沙店前厅经理",
  },
  {
    employeeNo: "10000000015",
    name: "彭丽",
    phone: "13900000015",
    gender: "FEMALE",
    roles: ["STAFF"],
    storeIndex: 2,
    hireDate: "2025-09-20",
    monthlySalary: "6000.00",
    remark: "演示：长沙店服务员",
  },
];

export interface DemoCategorySpec {
  code: string;
  name: string;
  sortOrder: number;
}

export const DEMO_CATEGORIES: readonly DemoCategorySpec[] = [
  { code: "DEMO_CAT_HOT", name: "热菜", sortOrder: 1 },
  { code: "DEMO_CAT_COLD", name: "凉菜", sortOrder: 2 },
  { code: "DEMO_CAT_STAPLE", name: "主食", sortOrder: 3 },
  { code: "DEMO_CAT_BBQ", name: "烧烤", sortOrder: 4 },
  { code: "DEMO_CAT_DRINK", name: "饮品", sortOrder: 5 },
];

export interface DemoGoodsSpec {
  code: string;
  name: string;
  categoryCode: string;
  guidePrice: string;
  unit: string;
  /** WEIGHTED = 按斤称重（单价 × 重量），演示称重流程 */
  pricingType: "FIXED" | "WEIGHTED";
  description: string;
}

export const DEMO_GOODS: readonly DemoGoodsSpec[] = [
  {
    code: "DEMO_GD_001",
    name: "干锅牛蛙",
    categoryCode: "DEMO_CAT_HOT",
    guidePrice: "88.00",
    unit: "份",
    pricingType: "FIXED",
    description: "招牌热菜，中辣可选",
  },
  {
    code: "DEMO_GD_002",
    name: "农家小炒肉",
    categoryCode: "DEMO_CAT_HOT",
    guidePrice: "42.00",
    unit: "份",
    pricingType: "FIXED",
    description: "湖南风味",
  },
  {
    code: "DEMO_GD_003",
    name: "酸菜鱼",
    categoryCode: "DEMO_CAT_HOT",
    guidePrice: "68.00",
    unit: "份",
    pricingType: "FIXED",
    description: "黑鱼现杀",
  },
  {
    code: "DEMO_GD_004",
    name: "毛血旺",
    categoryCode: "DEMO_CAT_HOT",
    guidePrice: "58.00",
    unit: "份",
    pricingType: "FIXED",
    description: "麻辣鲜香",
  },
  {
    code: "DEMO_GD_005",
    name: "凉拌黄瓜",
    categoryCode: "DEMO_CAT_COLD",
    guidePrice: "18.00",
    unit: "份",
    pricingType: "FIXED",
    description: "爽口小菜",
  },
  {
    code: "DEMO_GD_006",
    name: "夫妻肺片",
    categoryCode: "DEMO_CAT_COLD",
    guidePrice: "38.00",
    unit: "份",
    pricingType: "FIXED",
    description: "川味凉菜",
  },
  {
    code: "DEMO_GD_007",
    name: "蛋炒饭",
    categoryCode: "DEMO_CAT_STAPLE",
    guidePrice: "16.00",
    unit: "份",
    pricingType: "FIXED",
    description: "现炒",
  },
  {
    code: "DEMO_GD_008",
    name: "手工水饺",
    categoryCode: "DEMO_CAT_STAPLE",
    guidePrice: "22.00",
    unit: "份",
    pricingType: "FIXED",
    description: "猪肉白菜 12 只",
  },
  {
    code: "DEMO_GD_009",
    name: "烤羊肉串",
    categoryCode: "DEMO_CAT_BBQ",
    guidePrice: "6.00",
    unit: "串",
    pricingType: "FIXED",
    description: "炭火现烤",
  },
  {
    code: "DEMO_GD_010",
    name: "碳烤生蚝",
    categoryCode: "DEMO_CAT_BBQ",
    guidePrice: "12.00",
    unit: "个",
    pricingType: "FIXED",
    description: "蒜蓉粉丝",
  },
  {
    code: "DEMO_GD_011",
    name: "鲜榨橙汁",
    categoryCode: "DEMO_CAT_DRINK",
    guidePrice: "15.00",
    unit: "杯",
    pricingType: "FIXED",
    description: "当日现榨",
  },
  {
    code: "DEMO_GD_012",
    name: "酸梅汤（扎）",
    categoryCode: "DEMO_CAT_DRINK",
    guidePrice: "20.00",
    unit: "扎",
    pricingType: "FIXED",
    description: "解辣",
  },
  {
    code: "DEMO_GD_013",
    name: "清蒸鲈鱼",
    categoryCode: "DEMO_CAT_HOT",
    guidePrice: "45.00",
    unit: "斤",
    pricingType: "WEIGHTED",
    description: "称重计价，单价 / 斤",
  },
  {
    code: "DEMO_GD_014",
    name: "蒜蓉小龙虾",
    categoryCode: "DEMO_CAT_HOT",
    guidePrice: "78.00",
    unit: "斤",
    pricingType: "WEIGHTED",
    description: "称重计价，单价 / 斤",
  },
];

/** 桌台：区域 + 容量，覆盖前厅 / 包间 / 露台三种形态 */
export const DEMO_TABLES: ReadonlyArray<{ name: string; zone: string; capacity: number }> = [
  { name: "A01", zone: "前厅", capacity: 4 },
  { name: "A02", zone: "前厅", capacity: 4 },
  { name: "A03", zone: "前厅", capacity: 6 },
  { name: "A04", zone: "前厅", capacity: 2 },
  { name: "B01", zone: "包间", capacity: 10 },
  { name: "B02", zone: "包间", capacity: 12 },
  { name: "C01", zone: "露台", capacity: 4 },
  { name: "C02", zone: "露台", capacity: 6 },
];

/**
 * 顾客扫码点单演示配置：三家门店分别启用不同的主题与布局模板，
 * 用来走查多门店差异化 UI、桌码点单与桌台自助开台。
 */
export interface DemoConsumerSettingsSpec {
  storeIndex: number;
  themePreset: "CLASSIC" | "TEA" | "COFFEE" | "BISTRO" | "BBQ" | "HOTPOT";
  templateKey: "QUICK_ORDER" | "GROUP_DINING";
  heroTitle: string;
  announcement: string;
  accentColor: string;
}

export const DEMO_CONSUMER_SETTINGS: readonly DemoConsumerSettingsSpec[] = [
  {
    storeIndex: 0,
    themePreset: "BBQ",
    templateKey: "GROUP_DINING",
    heroTitle: "光谷店 · 围炉烧烤",
    announcement: "炭火现烤 · 扫桌码加菜不用等",
    accentColor: "#C2410C",
  },
  {
    storeIndex: 1,
    themePreset: "HOTPOT",
    templateKey: "GROUP_DINING",
    heroTitle: "江汉路 · 热辣火锅",
    announcement: "鲜切现涮 · 同桌多人一起点单",
    accentColor: "#B91C1C",
  },
  {
    storeIndex: 2,
    themePreset: "BISTRO",
    templateKey: "QUICK_ORDER",
    heroTitle: "长沙五一 · 小馆",
    announcement: "扫码点单 · 出餐更快",
    accentColor: "#0F766E",
  },
];

/** 公告：覆盖「全部门店 / 指定门店」两种范围、跨总部与门店两种署名、含一条已撤回样本 */
export interface DemoAnnouncementSpec {
  title: string;
  body: string;
  /** 发布者工号（DEMO_EMPLOYEES 里的 employeeNo 或超管 10000000001） */
  publisherEmployeeNo: string;
  /** null = ALL（全部门店）；数组 = 指定门店下标 */
  storeIndexes: readonly number[] | null;
  /** 相对今天的天数偏移：负数=过去 */
  startOffsetDays: number;
  endOffsetDays: number;
  /** 是否已撤回（撤回人是发布人本人） */
  revoked?: boolean;
}

export const DEMO_ANNOUNCEMENTS: readonly DemoAnnouncementSpec[] = [
  {
    title: "春节前排班与调休安排",
    body:
      "各门店：1 月起进入旺季，排班以店长在 App「排班」提交的版本为准，原则上不批连续 3 天以上调休。\n" +
      "需要在系统中提交的仅两类：跨店借调、连续请假 ≥3 天。其余口头报备即可。\n" +
      "财务将在每月 5 日前完成上月工时核对。",
    publisherEmployeeNo: "10000000001",
    storeIndexes: null,
    startOffsetDays: -2,
    endOffsetDays: 20,
  },
  {
    title: "光谷店明天上午设备检修，10:00 前不接单",
    body: "明天 08:00-10:00 后厨燃气管道年检，期间停止出餐，已下的预约单请前厅逐一电话改约。",
    publisherEmployeeNo: "10000000004",
    storeIndexes: [0],
    startOffsetDays: -1,
    endOffsetDays: 1,
  },
  {
    title: "（已撤回）系统升级通知",
    body: "原定今晚 23:00 的版本升级取消，收银与点单不受影响。本公告已撤回，仅留痕。",
    publisherEmployeeNo: "10000000002",
    storeIndexes: null,
    startOffsetDays: -3,
    endOffsetDays: 5,
    revoked: true,
  },
  {
    title: "下月起称重菜品统一改为双单位显示",
    body: "称重类菜品（清蒸鲈鱼、蒜蓉小龙虾等）在收银端将同时显示「斤」与「公斤」，单价口径不变。",
    publisherEmployeeNo: "10000000003",
    storeIndexes: [1, 2],
    startOffsetDays: 3,
    endOffsetDays: 40,
  },
];

/** 门店群聊：按门店给几条贴近真实的对话（含店长派活、员工回执、跨班次交接） */
export const DEMO_CHAT: ReadonlyArray<{
  storeIndex: number;
  /** 发送者工号 */
  employeeNo: string;
  content: string;
  /** 相对今天的天数偏移与时刻 */
  dayOffset: number;
  time: string;
}> = [
  {
    storeIndex: 0,
    employeeNo: "10000000004",
    content: "今晚有 3 桌预订（19:00 / 19:30 / 20:00），前厅提前摆台。",
    dayOffset: -1,
    time: "16:20",
  },
  {
    storeIndex: 0,
    employeeNo: "10000000008",
    content: "收到，包间 B01、B02 已经摆好。",
    dayOffset: -1,
    time: "16:34",
  },
  {
    storeIndex: 0,
    employeeNo: "10000000006",
    content: "牛蛙今天只剩 8 份，卖完记得在收银端沽清。",
    dayOffset: -1,
    time: "18:02",
  },
  {
    storeIndex: 0,
    employeeNo: "10000000005",
    content: "A03 客人要加一份蛋炒饭，已下单。",
    dayOffset: 0,
    time: "12:41",
  },
  {
    storeIndex: 0,
    employeeNo: "10000000009",
    content: "露台 C02 客人反馈风大，问能不能换到前厅。",
    dayOffset: 0,
    time: "13:05",
  },
  {
    storeIndex: 0,
    employeeNo: "10000000004",
    content: "换吧，C02 先暂停接待，等挡风板装上再说。",
    dayOffset: 0,
    time: "13:08",
  },
  {
    storeIndex: 1,
    employeeNo: "10000000010",
    content: "明天开始试新菜单，先把试吃反馈发群里。",
    dayOffset: -2,
    time: "15:10",
  },
  {
    storeIndex: 1,
    employeeNo: "10000000011",
    content: "酸菜鱼换黑鱼之后出餐快了 2 分钟，味道客人说更鲜。",
    dayOffset: -2,
    time: "20:45",
  },
  {
    storeIndex: 1,
    employeeNo: "10000000012",
    content: "下单备注「不要香菜」的客人越来越多了，建议选项里加一条。",
    dayOffset: 0,
    time: "11:52",
  },
  {
    storeIndex: 2,
    employeeNo: "10000000013",
    content: "这周工时统计我先核一遍，有异议今晚前说。",
    dayOffset: -1,
    time: "09:30",
  },
  {
    storeIndex: 2,
    employeeNo: "10000000014",
    content: "周六下午人手不够，想申请从光谷店借调 1 人。",
    dayOffset: 0,
    time: "10:15",
  },
  {
    storeIndex: 2,
    employeeNo: "10000000015",
    content: "我可以顶周六晚班。",
    dayOffset: 0,
    time: "10:22",
  },
];
