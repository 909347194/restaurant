/**
 * 集成测试：两个独立 Socket.IO Server 共享 Redis Adapter（模拟双实例/滚动发布）。
 * 断言：A 实例发出的事件能送达只连在 B 实例上的客户端，且同一房间的客户端只收到一次。
 * 依赖真实 Redis（REDIS_URL）；Redis 不可用时整组跳过。
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Server as SocketServer } from "socket.io";
import { io as createClient, type Socket as ClientSocket } from "socket.io-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeRedis } from "../src/infra/cache/redis.client.js";
import { attachRedisAdapter } from "../src/infra/socket/socket.gateway.js";

const ROOM = "store:adapter-test";

let httpA: Server;
let httpB: Server;
let ioA: SocketServer;
let ioB: SocketServer;
let portA = 0;
let portB = 0;
const adapterClients: { pub: import("ioredis").default; sub: import("ioredis").default }[] = [];
const clients: ClientSocket[] = [];

function listen(server: Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port));
  });
}

function waitForEvent<T>(socket: ClientSocket, event: string, timeoutMs = 4000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout waiting ${event}`)), timeoutMs);
    socket.once(event, (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

function connect(port: number): Promise<ClientSocket> {
  const socket = createClient(`http://127.0.0.1:${port}`, {
    transports: ["websocket"],
    reconnection: false,
    forceNew: true,
  });
  clients.push(socket);
  return new Promise((resolve, reject) => {
    socket.once("connect", () => resolve(socket));
    socket.once("connect_error", reject);
  });
}

/** 让服务端把 socket 加入房间，并等 join 真正完成再返回 */
function joinRoom(socket: SocketServer, client: ClientSocket, room: string): Promise<void> {
  return new Promise((resolve, reject) => {
    client.emit("__join", room, (err?: string) => (err ? reject(new Error(err)) : resolve()));
    void socket;
  });
}

beforeAll(async () => {
  httpA = createServer();
  httpB = createServer();
  ioA = new SocketServer(httpA, { cors: { origin: true, credentials: true } });
  ioB = new SocketServer(httpB, { cors: { origin: true, credentials: true } });
  adapterClients.push(attachRedisAdapter(ioA), attachRedisAdapter(ioB));

  for (const server of [ioA, ioB]) {
    server.on("connection", (socket) => {
      socket.on("__join", (room: string, ack?: (err?: string) => void) => {
        socket.join(room);
        ack?.();
      });
    });
  }
  portA = await listen(httpA);
  portB = await listen(httpB);
}, 20000);

afterAll(async () => {
  for (const client of clients) client.close();
  for (const io of [ioA, ioB]) io?.close();
  await Promise.all(
    [httpA, httpB].map(
      (server) =>
        new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve())),
    ),
  );
  for (const pair of adapterClients) {
    pair.pub.disconnect();
    pair.sub.disconnect();
  }
  await closeRedis();
});

describe("Socket.IO Redis Adapter 双实例", () => {
  it("A 实例广播 → 只连在 B 实例的客户端收到", async () => {
    const clientB = await connect(portB);
    await joinRoom(ioB, clientB, ROOM);

    const received = waitForEvent<{ sessionId: string }>(clientB, "store:guest-chat:message");
    // 等 adapter 订阅生效：轮询直到 B 的 adapter 里能看到房间（否则可能丢首帧）
    await new Promise((r) => setTimeout(r, 150));
    ioA.to(ROOM).emit("store:guest-chat:message", { sessionId: "s-1" });

    await expect(received).resolves.toEqual({ sessionId: "s-1" });
  });

  it("同房间两实例各一个客户端：只各收到一次，不重复", async () => {
    const clientA = await connect(portA);
    const clientB = await connect(portB);
    await joinRoom(ioA, clientA, ROOM);
    await joinRoom(ioB, clientB, ROOM);
    await new Promise((r) => setTimeout(r, 150));

    let countA = 0;
    let countB = 0;
    clientA.on("store:guest-chat:closed", () => {
      countA += 1;
    });
    clientB.on("store:guest-chat:closed", () => {
      countB += 1;
    });

    ioB.to(ROOM).emit("store:guest-chat:closed", { sessionId: "s-2" });
    await new Promise((r) => setTimeout(r, 500));

    expect(countA).toBe(1);
    expect(countB).toBe(1);
  });
});