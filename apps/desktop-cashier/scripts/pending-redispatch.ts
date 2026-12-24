/**
 * 验证「门店客户端上线 → 云端补发 PENDING → 真实出纸 → 管理端显示已打印」这一段。
 * 用本机 TCP 假打印机（9101/9102）接真实 ESC/POS 字节，复用 print-bridge 的 task-consumer。
 */
import { createServer } from "node:net";
import { io } from "socket.io-client";
import { PrintTaskConsumer } from "../electron/print-bridge/task-consumer";
import { ProcessedTaskCache } from "../electron/print-bridge/processed-store";
import { RetailPrintKitDriver } from "../electron/print-bridge/drivers/retail-print-kit.driver";

const API = process.env.API_BASE ?? "http://127.0.0.1:3000";
const STORE = process.env.STORE_ID!;
const CLIENT = process.env.CLIENT_ID ?? "UI-POS-01";
const bytes: Record<number, number> = {};

async function main() {
  const login = await fetch(`${API}/api/v1/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ employeeNo: "10000000001", password: process.env.SUPER_ADMIN_PASSWORD ?? "Admin@2026!" }),
  }).then((r) => r.json());
  const token = login.data.accessToken as string;

  for (const port of [9101, 9102]) {
    const srv = createServer((sock) => {
      sock.on("data", (b) => {
        bytes[port] = (bytes[port] ?? 0) + b.length;
      });
      sock.resume();
    });
    await new Promise<void>((res) => srv.listen(port, "127.0.0.1", () => res()));
  }
  console.log("假打印机已监听 9101 / 9102");

  const socket = io(API, { auth: { token: `Bearer ${token}` }, transports: ["websocket"] });
  await new Promise<void>((res, rej) => {
    socket.on("connect", () => res());
    socket.on("connect_error", rej);
  });

  const consumer = new PrintTaskConsumer({
    resolveDriver: (code: string) => ({
      driver: new RetailPrintKitDriver({
        transport: "NETWORK",
        address: `127.0.0.1:${code === "FRONT-01" ? 9101 : 9102}`,
        paperWidth: 80,
        profileId: "generic-80",
        statusTimeoutMs: 1500,
      }),
      paperWidth: 80,
    }),
    ack: (taskNo: string, result: string, reason?: string) =>
      new Promise((r) => socket.emit("print:task:ack", { taskNo, result, ...(reason ? { reason } : {}) }, () => r())),
    processed: new ProcessedTaskCache({ maxSize: 500 }),
    onEvent: (e: { printerCode: string; taskNo: string; result: string; reason?: string }) =>
      console.log(`[打印桥] ${e.printerCode} ${e.taskNo} → ${e.result}${e.reason ? ` (${e.reason})` : ""}`),
    onRetryableFailure: () => undefined,
  });
  socket.on("print:task:dispatch", (p: unknown) => {
    if (consumer.enqueue(p)) void consumer.drain();
  });

  const res = await new Promise((r) =>
    socket.emit("print:client:register", { clientId: CLIENT, storeId: STORE, printerCodes: ["FRONT-01", "KITCHEN-01"] }, r),
  );
  console.log("注册结果：", JSON.stringify(res));
  await new Promise((r) => setTimeout(r, 8000));
  console.log("各端口收到字节数：", JSON.stringify(bytes));
  socket.close();
  process.exit(0);
}
main().catch((e) => {
  console.error("异常：", e);
  process.exit(1);
});
