import { describe, expect, it } from "vitest";
import {
  buildConsumerSocketUrl,
  buildEnginePongPacket,
  buildSocketIoConnectPacket,
  parseConsumerSocketFrame,
  parseConsumerSocketFrames,
} from "../src/socketio.js";

describe("Socket.IO 直连地址", () => {
  it("http/https 转为 ws/wss 并固定 /socket.io 路径", () => {
    expect(buildConsumerSocketUrl("http://localhost:3000")).toBe(
      "ws://localhost:3000/socket.io/?EIO=4&transport=websocket",
    );
    expect(buildConsumerSocketUrl("https://api.example.com/")).toBe(
      "wss://api.example.com/socket.io/?EIO=4&transport=websocket",
    );
    // API 根地址带路径前缀时，Socket.IO 仍挂在服务根路径
    expect(buildConsumerSocketUrl("https://api.example.com/api/v1")).toBe(
      "wss://api.example.com/socket.io/?EIO=4&transport=websocket",
    );
  });

  it("空值或非 http(s) 地址返回空串（调用方走轮询兜底）", () => {
    expect(buildConsumerSocketUrl("")).toBe("");
    expect(buildConsumerSocketUrl("   ")).toBe("");
    expect(buildConsumerSocketUrl("/api")).toBe("");
    expect(buildConsumerSocketUrl("ws://localhost:3000")).toBe("");
  });
});

describe("握手包编码", () => {
  it("CONNECT 包把游客令牌放进 auth.token", () => {
    const packet = buildSocketIoConnectPacket("guest-token");
    expect(packet.startsWith("40")).toBe(true);
    expect(JSON.parse(packet.slice(2))).toEqual({ token: "guest-token" });
  });

  it("PONG 包原样回显 payload", () => {
    expect(buildEnginePongPacket()).toBe("3");
    expect(buildEnginePongPacket("probe")).toBe("3probe");
  });
});

describe("服务端帧解析", () => {
  it("解析 Engine.IO OPEN 并读取心跳配置", () => {
    expect(
      parseConsumerSocketFrame(
        '0{"sid":"abc","upgrades":[],"pingInterval":25000,"pingTimeout":20000}',
      ),
    ).toEqual({ kind: "open", sid: "abc", pingInterval: 25000, pingTimeout: 20000 });
  });

  it("OPEN 缺字段时使用默认心跳配置", () => {
    expect(parseConsumerSocketFrame("0{}")).toEqual({
      kind: "open",
      sid: undefined,
      pingInterval: 25000,
      pingTimeout: 20000,
    });
  });

  it("解析 ping / pong", () => {
    expect(parseConsumerSocketFrame("2")).toEqual({ kind: "ping", payload: "" });
    expect(parseConsumerSocketFrame("2probe")).toEqual({ kind: "ping", payload: "probe" });
    expect(parseConsumerSocketFrame("3")).toEqual({ kind: "pong" });
  });

  it("解析 Socket.IO CONNECT 与 CONNECT_ERROR", () => {
    expect(parseConsumerSocketFrame('40{"sid":"s-1"}')).toEqual({ kind: "connect", sid: "s-1" });
    expect(parseConsumerSocketFrame('44{"message":"UNAUTHORIZED: 凭证无效"}')).toEqual({
      kind: "connect_error",
      message: "UNAUTHORIZED: 凭证无效",
    });
    expect(parseConsumerSocketFrame("44")).toEqual({
      kind: "connect_error",
      message: "CONNECT_ERROR",
    });
  });

  it("解析事件帧（事件名 + payload）与 DISCONNECT", () => {
    expect(parseConsumerSocketFrame('42["consumer:menu:changed",{"storeId":"s-1"}]')).toEqual({
      kind: "event",
      event: "consumer:menu:changed",
      payload: { storeId: "s-1" },
    });
    expect(parseConsumerSocketFrame('42["ready",{"guest":true}]')).toEqual({
      kind: "event",
      event: "ready",
      payload: { guest: true },
    });
    expect(parseConsumerSocketFrame("41")).toEqual({ kind: "disconnect" });
  });

  it("多包帧逐包解析（兼容取首包），非法/未知帧安全忽略", () => {
    expect(parseConsumerSocketFrame('42["a",1]\x1e42["b",2]')).toEqual({
      kind: "event",
      event: "a",
      payload: 1,
    });
    expect(parseConsumerSocketFrames('42["a",1]\x1e2\x1e42["b",2]')).toEqual([
      { kind: "event", event: "a", payload: 1 },
      { kind: "ping", payload: "" },
      { kind: "event", event: "b", payload: 2 },
    ]);
    expect(parseConsumerSocketFrames("")).toEqual([]);
    expect(parseConsumerSocketFrame("")).toEqual({ kind: "ignored" });
    expect(parseConsumerSocketFrame("9unknown")).toEqual({ kind: "ignored" });
    expect(parseConsumerSocketFrame("42not-json")).toEqual({ kind: "ignored" });
    expect(parseConsumerSocketFrame('42["only-name"]')).toEqual({
      kind: "event",
      event: "only-name",
      payload: undefined,
    });
  });
});
