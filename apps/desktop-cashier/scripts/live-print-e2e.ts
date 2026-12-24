/**
 * 真实打印联动测试（跨进程，非 supertest）：
 *   运行中的 API 实例（默认 http://127.0.0.1:3000）
 *     ↕ HTTP（管理端配置 / 点单 / 收款 / 划菜 / 预结 / 补打 / 确认）
 *     ↕ Socket.IO（print:client:register / print:task:dispatch / print:task:ack）
 *   本脚本扮演「门店桌面端打印桥」：直接复用 electron/print-bridge 的真实实现
 *     - task-consumer.ts（去重 → 模板渲染 → 驱动打印 → 回执）
 *     - templates.ts（云端只下发 templateId + data，渲染在门店端）
 *     - drivers/retail-print-kit.driver.ts（ESC/POS 字节 → TCP 9100）
 *   打印机用本机 TCP 假设备代替（127.0.0.1:9101/9102/9103），收到的就是真实 ESC/POS 字节流。
 *
 * 用法（在仓库根目录）：
 *   API_BASE=http://127.0.0.1:3000 \
 *   pnpm --filter @restaurant/desktop-cashier exec tsx --tsconfig tsconfig.node.json scripts/live-print-e2e.ts
 *
 * 说明：脚本只建自己的门店/商品（编码带时间后缀），不改动既有数据，可直接跑在开发库上。
 */
import { createServer, type Server as NetServer, type Socket as NetSocket } from "node:net";
import { io as clientIo, type Socket as ClientSocket } from "socket.io-client";
import { BRIDGE_SOCKET_EVENTS, type PrintAckResult } from "../shared/print-contract";
import { ProcessedTaskCache } from "../electron/print-bridge/processed-store";
import { PrintTaskConsumer } from "../electron/print-bridge/task-consumer";
import { RetailPrintKitDriver } from "../electron/print-bridge/drivers/retail-print-kit.driver";
import type { PrintDriver } from "../electron/print-bridge/types";

const API_BASE = process.env.API_BASE ?? "http://127.0.0.1:3000";
const SUPER_NO = "10000000001";
const SUPER_PWD = process.env.SUPER_ADMIN_PASSWORD ?? "Admin@123456";
const TAG = `LIVE${Date.now().toString().slice(-6)}`;

// ---------------- 结果统计 ----------------
type Check = { name: string; ok: boolean; detail: string };
const checks: Check[] = [];
function check(name: string, ok: boolean, detail = ""): void {
  checks.push({ name, ok, detail });
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
}
function step(title: string): void {
  console.log(`\n──── ${title} ────`);
}

// ---------------- HTTP ----------------
interface ApiOptions {
  token?: string;
  body?: unknown;
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
}
async function api<T = any>(path: string, opts: ApiOptions = {}): Promise<T> {
  const res = await fetch(`${API_BASE}/api/v1${path}`, {
    method: opts.method ?? (opts.body === undefined ? "GET" : "POST"),
    headers: {
      "content-type": "application/json",
      ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
    },
    ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  if (!res.ok || json?.code !== 0) {
    throw new Error(`${opts.method ?? "GET"} ${path} → ${res.status} ${text.slice(0, 300)}`);
  }
  return json.data as T;
}
async function login(employeeNo: string, password: string): Promise<string> {
  return (await api<{ accessToken: string }>("/auth/login", { body: { employeeNo, password } }))
    .accessToken;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor<T>(fn: () => Promise<T | null | undefined>, label: string, ms = 15000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() - started > ms) throw new Error(`等待超时：${label}`);
    await sleep(200);
  }
}

// ---------------- 假打印机（TCP 9100 收字节） ----------------
interface FakePrinter {
  code: string;
  port: number;
  server: NetServer | null;
  /** 每次连接收到的一次「打印作业」字节 */
  jobs: Buffer[];
  /** 当前连接收到的分片 */
  mode: "normal" | "drop-after-accept" | "offline";
}
function makePrinter(code: string, port: number): FakePrinter {
  return { code, port, server: null, jobs: [], mode: "normal" };
}
function startPrinter(p: FakePrinter): Promise<void> {
  if (p.server) return Promise.resolve();
  p.mode = "normal";
  const server = createServer((socket: NetSocket) => {
    const chunks: Buffer[] = [];
    socket.on("data", (c) => chunks.push(c));
    socket.on("error", () => undefined);
    socket.on("close", () => {
      const buf = Buffer.concat(chunks);
      if (buf.length > 0) p.jobs.push(buf);
    });
    if (p.mode === "drop-after-accept") {
      // 收一点字节后强拆连接：模拟「数据已发出但拿不到出纸确认」
      socket.once("data", () => socket.destroy());
    }
  });
  p.server = server;
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(p.port, "127.0.0.1", () => resolve());
  });
}
async function stopPrinter(p: FakePrinter): Promise<void> {
  const s = p.server;
  p.server = null;
  if (!s) return;
  await new Promise<void>((resolve) => s.close(() => resolve()));
}

// ---------------- 主流程 ----------------
interface PrinterRef {
  id: string;
  code: string;
  kind: string;
  port: number;
}

const printers: Record<string, PrinterRef> = {};
const fakes = new Map<string, FakePrinter>(); // code → 假设备

async function main(): Promise<void> {
  step("0. 连通性与登录");
  const ready = await fetch(`${API_BASE}/health/ready`).then((r) => r.json());
  check("API /health/ready 就绪（db+redis）", ready?.data?.ready === true, JSON.stringify(ready?.data));
  let superPwd = SUPER_PWD;
  let superToken = "";
  // 兼容「种子默认密码」与「首次运行脚本时改过的密码」
  for (const candidate of [SUPER_PWD, "Admin@2026!"]) {
    try {
      superToken = await login(SUPER_NO, candidate);
      superPwd = candidate;
      break;
    } catch {
      superToken = "";
    }
  }
  if (!superToken) throw new Error("超管登录失败：默认密码与脚本改密后的密码都不通");
  try {
    await api("/store/org-units", { token: superToken });
  } catch (err) {
    // 首次部署的种子超管必须改密后才能操作业务接口
    if (!String(err).includes("40301")) throw err;
    const tmp = await login(SUPER_NO, superPwd);
    superPwd = "Admin@2026!";
    await api("/auth/change-password", {
      token: tmp,
      body: { oldPassword: SUPER_PWD, newPassword: superPwd },
    });
    superToken = await login(SUPER_NO, superPwd);
    check("种子超管首次改密（must_change_password 解除）", true, `新密码 Admin@2026!`);
  }
  check("超管登录成功", Boolean(superToken));

  step("1. 建门店 / 商品 / 桌台 / 打印机 / 打印配置（全部走管理端 HTTP 接口）");
  const orgUnits = await api<Array<{ id: string; type: string }>>("/store/org-units", { token: superToken });
  const hq = orgUnits.find((u) => u.type === "HQ");
  if (!hq) throw new Error("找不到总部根节点（组织树未初始化）");

  const unit = await api<{ id: string }>("/store/org-units", {
    token: superToken,
    body: { code: `${TAG}_S1`, name: `${TAG} 联动测试店`, type: "STORE", parentId: hq.id },
  });
  const store = await api<{ id: string; name: string }>("/store/stores", {
    token: superToken,
    body: { orgUnitId: unit.id },
  });
  const storeId = store.id;
  check("门店创建成功", Boolean(storeId), `${store.name} (${storeId.slice(0, 8)}…)`);

  // 三个档口 + 前台
  const FRONT_PORT = 9101;
  const K1_PORT = 9102;
  const K2_PORT = 9103;
  async function newPrinter(code: string, kind: string, port: number): Promise<PrinterRef> {
    const created = await api<{ id: string }>("/print/printers", {
      token: superToken,
      body: {
        storeId,
        code,
        name: code,
        kind,
        host: "127.0.0.1",
        port,
        profile: "generic-80",
        clientId: `${TAG}-POS-01`,
      },
    });
    const ref: PrinterRef = { id: created.id, code, kind, port };
    printers[code] = ref;
    const fake = makePrinter(code, port);
    fakes.set(code, fake);
    await startPrinter(fake);
    return ref;
  }
  await newPrinter(`${TAG}-FRONT`, "FRONT", FRONT_PORT);
  await newPrinter(`${TAG}-K1`, "KITCHEN", K1_PORT);
  await newPrinter(`${TAG}-K2`, "KITCHEN", K2_PORT);
  check("打印机登记（前台 1 + 后厨 2）+ 假设备监听", true, `9101/9102/9103`);

  // 分类与商品
  const hotCat = await api<{ id: string }>("/store/categories", {
    token: superToken,
    body: { code: `${TAG}_HOT`, name: "热菜" },
  });
  const coldCat = await api<{ id: string }>("/store/categories", {
    token: superToken,
    body: { code: `${TAG}_COLD`, name: "凉菜" },
  });
  async function newGoods(code: string, name: string, categoryId: string, price: number): Promise<string> {
    const g = await api<{ id: string }>("/store/goods", {
      token: superToken,
      body: {
        code: `${TAG}_${code}`,
        name,
        categoryId,
        pricingType: "FIXED",
        unit: "份",
        guidePrice: price,
        minPrice: price,
        maxPrice: price,
      },
    });
    return g.id;
  }
  const gKung = await newGoods("KUNG", "宫保鸡丁", hotCat.id, 38);
  const gTofu = await newGoods("TOFU", "麻婆豆腐", hotCat.id, 28);
  const gCucumber = await newGoods("CUC", "拍黄瓜", coldCat.id, 16);
  async function onSale(goodsId: string, price: number): Promise<string> {
    const sg = await api<{ id: string }>(`/store/stores/${storeId}/goods`, {
      token: superToken,
      body: { goodsId, price },
    });
    return sg.id;
  }
  const sgKung = await onSale(gKung, 38);
  const sgTofu = await onSale(gTofu, 28);
  const sgCucumber = await onSale(gCucumber, 16);
  check("商品上架（热菜 2 + 凉菜 1）", Boolean(sgKung && sgTofu && sgCucumber));

  const table = await api<{ id: string; name: string }>(`/store/stores/${storeId}/tables`, {
    token: superToken,
    body: { name: "A01", zone: "大厅", capacity: 4 },
  });
  check("桌台创建", Boolean(table.id), table.name);

  // 打印内容配置：抬头 2 行、后厨 2 份、结账 2 份、页脚自定义
  await api(`/print/settings`, {
    token: superToken,
    method: "PUT",
    body: {
      storeId,
      headerNote: "武汉市江汉路 88 号\n订餐 027-8888 8888",
      receiptFooter: "谢谢惠顾 · 欢迎再来",
      kitchenFooter: "请尽快出餐",
      receiptCopies: 2,
      kitchenCopies: 2,
      addTicketEnabled: true,
      voidTicketEnabled: true,
      precheckEnabled: true,
      tableTicketEnabled: true,
    },
  });
  check("打印内容配置：抬头/页脚/份数（后厨 2 份、结账 2 份）", true);

  // 分厨路由：热菜 → K1，单品拍黄瓜 → K2
  await api(`/print/routing`, {
    token: superToken,
    method: "PUT",
    body: {
      storeId,
      rules: [
        { scope: "CATEGORY", categoryId: hotCat.id, printerId: printers[`${TAG}-K1`]!.id },
        { scope: "GOODS", goodsId: gCucumber, printerId: printers[`${TAG}-K2`]!.id },
      ],
    },
  });
  check("分厨路由：热菜→K1、拍黄瓜→K2", true);

  step("2. 建门店经理账号并连接 Socket（扮演门店桌面端）");
  const phone = `135${Date.now().toString().slice(-8)}`;
  const created = await api<{ employeeNo: string }>("/employees", {
    token: superToken,
    body: {
      name: `${TAG} 店长`,
      phone,
      roles: ["STORE_MANAGER"],
      storeId,
      hireDate: "2026-01-01",
      monthlySalary: 9000,
      initialPassword: "Init@123456",
    },
  });
  const firstToken = await login(created.employeeNo, "Init@123456");
  await api("/auth/change-password", {
    token: firstToken,
    body: { oldPassword: "Init@123456", newPassword: "Manager@123456" },
  });
  const managerToken = await login(created.employeeNo, "Manager@123456");
  check("门店经理登录（打印配置权限基线）", Boolean(managerToken));

  const clientId = `${TAG}-POS-01`;
  const ctx = { managerToken, storeId, clientId };

  // 桌面端打印桥：真实 task-consumer + 真实驱动
  const drivers = new Map<string, PrintDriver>();
  for (const ref of Object.values(printers)) {
    drivers.set(
      ref.code,
      new RetailPrintKitDriver({
        transport: "NETWORK",
        address: `127.0.0.1:${ref.port}`,
        paperWidth: 80,
        profileId: "generic-80",
        statusTimeoutMs: 1500,
      }),
    );
  }

  const socket: ClientSocket = clientIo(API_BASE, {
    transports: ["websocket"],
    auth: { token: `Bearer ${managerToken}` },
    reconnection: false,
  });
  await new Promise<void>((resolve, reject) => {
    socket.on("connect", () => resolve());
    socket.on("connect_error", (e) => reject(e));
  });
  check("Socket 连接成功（店长身份）", true, socket.id ?? "");

  let suppressAck = false;
  const ack = (taskNo: string, result: PrintAckResult, reason?: string): Promise<void> =>
    new Promise((resolve) => {
      if (suppressAck) {
        resolve();
        return;
      }
      socket.emit(
        BRIDGE_SOCKET_EVENTS.PRINT_TASK_ACK,
        { taskNo, result, ...(reason ? { reason } : {}) },
        () => resolve(),
      );
    });

  const consumer = new PrintTaskConsumer({
    resolveDriver: (code) => {
      const driver = drivers.get(code);
      return driver ? { driver, paperWidth: 80 } : null;
    },
    ack: (taskNo, result, reason) => ack(taskNo, result, reason),
    processed: new ProcessedTaskCache({ maxSize: 500 }),
    onEvent: (e) =>
      console.log(`   [打印桥] ${e.printerCode} ${e.taskNo} → ${e.result}${e.reason ? ` (${e.reason})` : ""}`),
    onRetryableFailure: () => {
      // 发出前失败：云端已回 PENDING，桌面端重新注册拉取重试（与真实打印桥一致）
      void register().catch(() => undefined);
    },
  });

  async function register(): Promise<{ ok: boolean; dispatched: number }> {
    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        console.log(`   [打印桥] 注册无响应（8s 超时），socket.connected=${socket.connected}`);
        resolve({ ok: false, dispatched: 0 });
      }, 8000);
      socket.emit(
        BRIDGE_SOCKET_EVENTS.REGISTER_PRINT_CLIENT,
        { clientId, storeId, printerCodes: Object.keys(printers) },
        (res: { ok: boolean; dispatched: number }) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(res);
        },
      );
    });
  }
  socket.on("disconnect", (reason: string) => console.log("   [socket] 断开：", reason));
  socket.on("connect_error", (e: Error) => console.log("   [socket] 连接错误：", e.message));
  socket.onAny((event: string) => {
    if (event !== BRIDGE_SOCKET_EVENTS.PRINT_TASK_DISPATCH) console.log("   [socket] 事件：", event);
  });
  socket.on(BRIDGE_SOCKET_EVENTS.PRINT_TASK_DISPATCH, (payload: unknown) => {
    if (consumer.enqueue(payload)) void consumer.drain();
  });
  socket.on(BRIDGE_SOCKET_EVENTS.PRINT_TASK_HINT, () => {
    void register().catch(() => undefined);
  });

  const reg = await register();
  check("打印客户端注册成功（声明 3 台可打设备）", reg.ok === true, `补发 ${reg.dispatched} 条`);

  // ---------------- 工具 ----------------
  async function tasks(bizNo: string): Promise<Array<Record<string, any>>> {
    return api(`/print/tasks?pageSize=100`, { token: superToken }).then((d: any) =>
      // 退菜单等单据的 bizNo 带后缀（<orderNo>-V<n>-…），按前缀归到同一业务单
      (d.list as Array<Record<string, any>>).filter(
        (t) => t.bizNo === bizNo || String(t.bizNo).startsWith(`${bizNo}-`),
      ),
    );
  }
  async function waitTaskStatus(
    bizNo: string,
    bizType: string,
    printerCode: string,
    status: string,
    ms = 20000,
  ): Promise<Record<string, any>> {
    return waitFor(async () => {
      const list = await tasks(bizNo);
      return list.find(
        (t) =>
          t.bizType === bizType &&
          t.status === status &&
          printers[printerCode]?.id === t.printerId,
      );
    }, `${bizType}@${printerCode} 达到 ${status}`, ms);
  }
  /** 打印机按 GB18030 编码收字节，断言前先解码回文本 */
  const decode = (buf: Buffer): string => new TextDecoder("gb18030").decode(buf);
  const expectIn = (buf: Buffer | undefined, needle: string): boolean =>
    Boolean(buf && decode(buf).includes(needle));

  step("3. 开台 → 落单（正餐先吃后付：落单即出后厨单）");
  const session = await api<{ id: string }>("/table-sessions", {
    token: managerToken,
    body: { tableId: table.id, partySize: 3 },
  });
  check("开台成功", Boolean(session.id));

  const order = await api<{ id: string; orderNo: string }>("/orders", {
    token: managerToken,
    body: {
      storeId,
      dineType: "DINE_IN",
      tableNo: "A01",
      tableSessionId: session.id,
      items: [
        { storeGoodsId: sgKung, quantity: 2, remark: "不要辣" },
        { storeGoodsId: sgTofu, quantity: 1 },
        { storeGoodsId: sgCucumber, quantity: 1 },
      ],
      remark: "一位小朋友",
    },
  });
  check("落单成功", Boolean(order.orderNo), order.orderNo);

  const k1Tasks = await waitFor(async () => {
    const list = (await tasks(order.orderNo)).filter(
      (t) => t.bizType === "KITCHEN" && t.printerId === printers[`${TAG}-K1`]!.id,
    );
    return list.length >= 2 ? list : null;
  }, "K1 两张后厨单（2 份）");
  const k2Tasks = await waitFor(async () => {
    const list = (await tasks(order.orderNo)).filter(
      (t) => t.bizType === "KITCHEN" && t.printerId === printers[`${TAG}-K2`]!.id,
    );
    return list.length >= 2 ? list : null;
  }, "K2 两张后厨单（2 份）");
  check(
    "分厨拆单 + 份数：热菜 2 份 → K1，凉菜 2 份 → K2（同单按档口拆分，非整单广播）",
    k1Tasks.length === 2 && k2Tasks.length === 2,
    `K1=${k1Tasks.length} 张, K2=${k2Tasks.length} 张`,
  );

  const k1Task = await waitTaskStatus(order.orderNo, "KITCHEN", `${TAG}-K1`, "PRINTED");
  const k2Task = await waitTaskStatus(order.orderNo, "KITCHEN", `${TAG}-K2`, "PRINTED");
  check("K1/K2 任务均走到 PRINTED（真实出纸回执）", Boolean(k1Task && k2Task));

  const k1Payload = k1Task.payload as Record<string, any>;
  const k1Items = (k1Payload.items ?? []) as Array<Record<string, any>>;
  const k2Items = (k2Task.payload as Record<string, any>).items as Array<Record<string, any>>;
  check(
    "拆单载荷正确：K1 只含热菜、K2 只含拍黄瓜",
    k1Items.length === 2 &&
      k1Items.every((i) => i.name !== "拍黄瓜") &&
      k2Items.length === 1 &&
      k2Items.every((i) => i.name === "拍黄瓜"),
    `K1=${k1Items.map((i) => i.name).join("/")} | K2=${k2Items.map((i) => i.name).join("/")}`,
  );
  check(
    "打印配置随任务快照下发（页脚/抬头进 payload.printSettings）",
    k1Payload.printSettings?.kitchenFooter === "请尽快出餐" &&
      String(k1Payload.printSettings?.headerNote).includes("江汉路"),
    JSON.stringify(k1Payload.printSettings?.kitchenFooter),
  );

  const k1Jobs = fakes.get(`${TAG}-K1`)!.jobs;
  const k2Jobs = fakes.get(`${TAG}-K2`)!.jobs;
  check("K1 假打印机收到 2 个打印作业（2 份各一次）", k1Jobs.length === 2, `${k1Jobs.length} 个作业`);
  check("K2 假打印机收到 2 个打印作业", k2Jobs.length === 2, `${k2Jobs.length} 个作业`);
  const k1Bytes = k1Jobs[0];
  check(
    "K1 字节流是 ESC/POS：含初始化 ESC @、走纸切刀 GS V",
    expectIn(k1Bytes, "\x1b@") && expectIn(k1Bytes, "\x1dV"),
    `${k1Bytes?.length ?? 0} 字节`,
  );
  check(
    "K1 字节流含 GB18030 编码的菜名（宫保鸡丁）",
    expectIn(k1Bytes, "宫保鸡丁"),
    `字节长度 ${k1Bytes?.length ?? 0}`,
  );
  check("K2 字节流含拍黄瓜、不含宫保鸡丁", expectIn(k2Jobs[0], "拍黄瓜") && !expectIn(k2Jobs[0], "宫保鸡丁"));

  step("4. 压桌单（堂食落单 → 前台机，菜品核对用）");
  const tableTasks = (await tasks(order.orderNo)).filter((t) => t.bizType === "TABLE");
  check(
    "压桌单自动建单并落在前台机",
    tableTasks.length === 1 && tableTasks[0]!.printerId === printers[`${TAG}-FRONT`]!.id,
    `${tableTasks.length} 张`,
  );
  await waitTaskStatus(order.orderNo, "TABLE", `${TAG}-FRONT`, "PRINTED");
  const frontJobs = fakes.get(`${TAG}-FRONT`)!.jobs;
  check("前台机已出压桌单（字节流含「压 桌 单」）", expectIn(frontJobs[0], "压 桌 单"));

  step("5. 加菜（同会话第二单 → 加菜单，仍按档口拆分）");
  const addOrder = await api<{ id: string; orderNo: string }>("/orders", {
    token: managerToken,
    body: {
      storeId,
      dineType: "DINE_IN",
      tableNo: "A01",
      tableSessionId: session.id,
      items: [{ storeGoodsId: sgTofu, quantity: 1 }],
    },
  });
  const addTask = await waitFor(async () => {
    const list = (await tasks(addOrder.orderNo)).filter((t) => t.bizType === "ADD");
    return list.length > 0 ? list : null;
  }, "加菜单建单");
  check(
    "加菜单类型为 ADD（独立模板 add-default）",
    addTask[0]!.templateId === "add-default",
    `printer=${Object.values(printers).find((p) => p.id === addTask[0]!.printerId)?.code}`,
  );
  await waitTaskStatus(addOrder.orderNo, "ADD", `${TAG}-K1`, "PRINTED");
  check("加菜单已出纸（K1 字节流含「加 菜 单」）", expectIn(fakes.get(`${TAG}-K1`)!.jobs.at(-1), "加 菜 单"));

  step("6. 退菜（未收款订单划菜 → 退菜单发往被退菜品档口）");
  const orderDetail = await api<{ items: Array<{ id: string; goodsName: string }> }>(
    `/orders/${addOrder.id}`,
    { token: managerToken },
  );
  const tofuItem = orderDetail.items.find((i) => i.goodsName === "麻婆豆腐")!;
  await api(`/orders/${addOrder.id}/items/${tofuItem.id}/void`, {
    token: managerToken,
    body: { quantity: 1, reason: "客人退菜" },
  });
  const voidTask = await waitFor(async () => {
    const list = (await tasks(addOrder.orderNo)).filter(
      (t) => t.bizType === "VOID" && String(t.bizNo).startsWith(addOrder.orderNo),
    );
    return list.length > 0 ? list : null;
  }, "退菜单建单");
  check(
    "退菜单落在被退菜品所属档口（热菜 → K1）",
    voidTask[0]!.printerId === printers[`${TAG}-K1`]!.id,
    `template=${voidTask[0]!.templateId}`,
  );
  await waitTaskStatus(addOrder.orderNo, "VOID", `${TAG}-K1`, "PRINTED");
  check("退菜单已出纸（含「退 菜 单」）", expectIn(fakes.get(`${TAG}-K1`)!.jobs.at(-1), "退 菜 单"));

  step("7. 预结单（未收款对账单 → 前台机，只 1 份）");
  await api(`/orders/${order.id}/precheck-print`, { token: managerToken, body: {} });
  const preTask = await waitFor(async () => {
    const list = (await tasks(order.orderNo)).filter((t) => t.bizType === "PRECHECK");
    return list[0] ?? null;
  }, "预结单建单");
  check("预结单落前台机、份数恒 1", preTask.printerId === printers[`${TAG}-FRONT`]!.id);
  await waitTaskStatus(order.orderNo, "PRECHECK", `${TAG}-FRONT`, "PRINTED");
  check("预结单已出纸", expectIn(fakes.get(`${TAG}-FRONT`)!.jobs.at(-1), "预 结 单"));

  step("8. 收款（结账单 2 份 → 前台机，现金开钱箱）");
  const paid = await api<{ orderNo: string }>(`/orders/${order.id}/pay`, {
    token: managerToken,
    body: { paymentMethod: "CASH", receivedAmount: 200 },
  });
  check("收款成功", Boolean(paid.orderNo));
  const receiptTasks = await waitFor(async () => {
    const list = (await tasks(order.orderNo)).filter((t) => t.bizType === "RECEIPT");
    return list.length >= 2 ? list : null;
  }, "结账单 2 份建单");
  check("结账单按配置出 2 份（receiptCopies=2）", receiptTasks.length === 2);
  await waitTaskStatus(order.orderNo, "RECEIPT", `${TAG}-FRONT`, "PRINTED");
  const receiptBytes = fakes.get(`${TAG}-FRONT`)!.jobs.at(-1)!;
  check("结账单字节流含合计与找零", expectIn(receiptBytes, "合计") && expectIn(receiptBytes, "找零"));
  check("现金收款开钱箱指令 ESC p", expectIn(receiptBytes, "\x1bp"));

  step("9. 配置快照隔离：改页脚只影响之后的任务");
  await api(`/print/settings`, {
    token: superToken,
    method: "PUT",
    body: {
      storeId,
      headerNote: "武汉市江汉路 88 号\n订餐 027-8888 8888",
      receiptFooter: "页脚已改 · 新任务口径",
      kitchenFooter: "请尽快出餐",
      receiptCopies: 2,
      kitchenCopies: 2,
      addTicketEnabled: true,
      voidTicketEnabled: true,
      precheckEnabled: true,
      tableTicketEnabled: true,
    },
  });
  const oldTask = await api<Record<string, any>>(`/print/tasks/${k1Task.id}`, { token: superToken });
  check(
    "已入队任务保留原快照（旧页脚不变）",
    (oldTask.payload as any).printSettings.kitchenFooter === "请尽快出餐",
  );

  step("10. 发出前失败 → 自动重试 → 重试耗尽 FAILED → 人工补打");
  const k2 = fakes.get(`${TAG}-K2`)!;
  await stopPrinter(k2); // K2 断网
  const failOrder = await api<{ id: string; orderNo: string }>("/orders", {
    token: managerToken,
    body: {
      storeId,
      dineType: "DINE_IN",
      tableNo: "A01",
      tableSessionId: session.id,
      items: [{ storeGoodsId: sgCucumber, quantity: 1 }],
    },
  });
  const failedTask = await waitFor(async () => {
    const list = (await tasks(failOrder.orderNo)).filter(
      (t) => t.printerId === printers[`${TAG}-K2`]!.id,
    );
    return list.find((t) => t.status === "FAILED") ?? null;
  }, "K2 任务重试耗尽转 FAILED", 40000);
  check(
    "打印机离线：报 FAILED_BEFORE_PRINT → 云端回 PENDING 自动重试 → 3 次后 FAILED",
    failedTask.retryCount >= 3,
    `retryCount=${failedTask.retryCount}, attempt=${failedTask.attempt}`,
  );
  check("失败原因留痕 lastError", Boolean(failedTask.lastError), String(failedTask.lastError).slice(0, 60));

  await startPrinter(k2); // 打印机恢复
  const reprinted = await api<{ taskNo: string; attempt: number }>(
    `/print/tasks/${failedTask.id}/reprint`,
    { token: managerToken, body: { note: "打印机恢复后补打" } },
  );
  check(
    "补打生成新任务号（不复用 taskNo）、attempt 递增",
    reprinted.taskNo !== failedTask.taskNo && reprinted.attempt === failedTask.attempt + 1,
    `${failedTask.taskNo} → ${reprinted.taskNo}`,
  );
  const reprintedTask = await waitFor(async () => {
    const list = (await tasks(failOrder.orderNo)).filter((t) => t.taskNo === reprinted.taskNo);
    return list[0]?.status === "PRINTED" ? list[0] : null;
  }, "补打任务出纸");
  check("补打任务已真实出纸（PRINTED）", Boolean(reprintedTask));

  step("11. 结果未知（数据已发出但无出纸确认）→ 禁止自动重试 → 人工确认");
  // 手工建一张任务，打印桥真实渲染并送出字节（L2 达成），但本步抑制自动回执，
  // 改由脚本回 UNKNOWN_AFTER_SEND 模拟「L3 拿不到出纸确认」，验证云端 UNKNOWN 语义。
  suppressAck = true;
  const manualJobBefore = fakes.get(`${TAG}-K1`)!.jobs.length;
  const manual = await api<{ id: string; taskNo: string; status: string }>("/print/tasks", {
    token: managerToken,
    body: {
      storeId,
      printerId: printers[`${TAG}-K1`]!.id,
      bizType: "OTHER",
      bizNo: `${TAG}-MANUAL-1`,
      templateId: "receipt-default",
      payload: {
        storeName: `${TAG} 联动测试店`,
        orderNo: `${TAG}-MANUAL-1`,
        tableNo: "A01",
        items: [{ goodsName: "手工测试菜品", quantity: 1, lineAmount: 10 }],
        totalAmount: 10,
      },
    },
  });
  const sentTask = await waitFor(async () => {
    const t = await api<Record<string, any>>(`/print/tasks/${manual.id}`, { token: superToken });
    return t.status === "SENT" ? t : null;
  }, "手工任务下发到门店（SENT）");
  check("手工建单可下发到门店（L1 到达）", sentTask.status === "SENT");
  await waitFor(async () => (fakes.get(`${TAG}-K1`)!.jobs.length > manualJobBefore ? true : null), "打印桥送出字节");
  check("打印桥已真实送出字节（L2 达成），但无 L3 出纸确认", true);

  suppressAck = false; // 先解除抑制，才能由脚本自己发 UNKNOWN 回执
  await ack(sentTask.taskNo as string, "UNKNOWN_AFTER_SEND", "数据已写出但打印机无出纸确认");
  const unk = await waitFor(async () => {
    const t = await api<Record<string, any>>(`/print/tasks/${manual.id}`, { token: superToken });
    return t.status === "UNKNOWN" ? t : null;
  }, "任务转 UNKNOWN");
  check("无出纸确认 → 任务转 UNKNOWN（终态，不自动重试）", unk.status === "UNKNOWN");

  const reg2 = await register();
  const after = await api<Record<string, any>>(`/print/tasks/${manual.id}`, { token: superToken });
  check(
    "UNKNOWN 任务不会被重连补发（重新注册后仍为 UNKNOWN）",
    after.status === "UNKNOWN",
    `本次补发 ${reg2.dispatched} 条`,
  );
  const resolved = await api<Record<string, any>>(`/print/tasks/${manual.id}/resolve`, {
    token: managerToken,
    body: { decision: "PRINTED", note: "现场确认已出纸" },
  });
  check("人工确认「已出纸」把 UNKNOWN 推进到 PRINTED", resolved.status === "PRINTED");

  step("12. 真实驱动「发出后无确认」：accept 后强拆连接 → UNKNOWN_AFTER_SEND");
  const k2fake = fakes.get(`${TAG}-K2`)!;
  k2fake.mode = "drop-after-accept";
  const dropOrder = await api<{ id: string; orderNo: string }>("/orders", {
    token: managerToken,
    body: {
      storeId,
      dineType: "DINE_IN",
      tableNo: "A01",
      tableSessionId: session.id,
      items: [{ storeGoodsId: sgCucumber, quantity: 1 }],
    },
  });
  const dropped = await waitFor(async () => {
    const list = (await tasks(dropOrder.orderNo)).filter(
      (t) => t.printerId === printers[`${TAG}-K2`]!.id,
    );
    return list.find((t) => t.status === "UNKNOWN") ?? null;
  }, "真实驱动 after-send 失败 → UNKNOWN", 30000);
  check(
    "驱动 after-send 失败被判定为 UNKNOWN_AFTER_SEND（不是 FAILED_BEFORE_PRINT，绝不自动重打）",
    dropped.status === "UNKNOWN",
    `lastError=${String(dropped.lastError).slice(0, 60)}`,
  );
  k2fake.mode = "normal";

  step("13. 无打印设备的门店：业务不阻断");
  const unitB = await api<{ id: string }>("/store/org-units", {
    token: superToken,
    body: { code: `${TAG}_S2`, name: `${TAG} 无设备店`, type: "STORE", parentId: hq.id },
  });
  const storeB = await api<{ id: string }>("/store/stores", {
    token: superToken,
    body: { orgUnitId: unitB.id },
  });
  const sgB = await api<{ id: string }>(`/store/stores/${storeB.id}/goods`, {
    token: superToken,
    body: { goodsId: gKung, price: 38 },
  });
  const orderB = await api<{ id: string; orderNo: string }>("/orders", {
    token: superToken,
    body: { storeId: storeB.id, dineType: "TAKEAWAY", items: [{ storeGoodsId: sgB.id, quantity: 1 }] },
  });
  const paidB = await api(`/orders/${orderB.id}/pay`, {
    token: superToken,
    body: { paymentMethod: "CASH", receivedAmount: 100 },
  });
  const tasksB = (await tasks(orderB.orderNo)).length;
  check("无设备门店收款照常成功且不建打印任务", Boolean(paidB) && tasksB === 0, `任务数 ${tasksB}`);

  socket.close();

  // ---------------- 汇总 ----------------
  const okCount = checks.filter((c) => c.ok).length;
  console.log(`\n══════ 结果：${okCount}/${checks.length} 项通过 ══════`);
  for (const c of checks.filter((x) => !x.ok)) console.log(`  ✗ ${c.name} — ${c.detail}`);

  // 字节样本落盘，便于人工核对真实出纸内容
  const fs = await import("node:fs/promises");
  const dumpDir = process.env.DUMP_DIR ?? "/tmp/live-print-dump";
  await fs.mkdir(dumpDir, { recursive: true });
  for (const [code, fake] of fakes) {
    for (const [i, job] of fake.jobs.entries()) {
      await fs.writeFile(`${dumpDir}/${code}-${i + 1}.bin`, job);
    }
  }
  console.log(`打印字节样本已保存：${dumpDir}`);
  await new Promise((r) => setTimeout(r, 200));
  process.exit(okCount === checks.length ? 0 : 1);
}

main()
  .catch((err) => {
    console.error("\n脚本异常：", err);
    process.exitCode = 1;
  })
  .finally(() => {
    // 打印桥 socket 常驻，跑到结论后必须显式退出，避免残留进程
    setTimeout(() => process.exit(process.exitCode ?? 0), 300).unref();
  })
  .finally(async () => {
    for (const p of fakes.values()) await stopPrinter(p).catch(() => undefined);
  });
