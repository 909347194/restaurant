/**
 * 小程序端 Socket.IO v4 WebSocket 直连协议（Engine.IO v4 over WebSocket）的纯函数编解码。
 * consumer-core 不依赖 Socket.IO 客户端：H5 用 socket.io-client，小程序用 Taro.connectSocket，
 * 两端共用同一套事件语义（realtime.ts 的 mapRealtimeEvent）。
 *
 * 协议约定（后端 Socket.IO v4，默认 namespace `/`）：
 * - 连接 URL：`ws(s)://<host>/socket.io/?EIO=4&transport=websocket`
 * - 服务端先发 Engine.IO OPEN：`0{"sid":...,"pingInterval":25000,"pingTimeout":20000}`
 * - 客户端发 Socket.IO CONNECT：`40{"token":"<游客令牌>"}`（与服务端 handshake.auth.token 对齐）
 * - 服务端回 CONNECT：`40{"sid":...}`；鉴权失败回 CONNECT_ERROR：`44{"message":"UNAUTHORIZED: ..."}`
 * - 服务端事件：`42["event",payload]`；服务端心跳：`2`，客户端回 `3`（带 payload 时原样回显）
 */

/** 把 HTTP(S) API 根地址转为 Socket.IO v4 的 WebSocket 直连地址；非法/空地址返回空串 */
export function buildConsumerSocketUrl(apiBaseUrl: string): string {
  const base = apiBaseUrl.trim();
  if (!base) return "";
  const match = /^(https?):\/\/([^/]+)/i.exec(base);
  if (!match?.[1] || !match[2]) return "";
  const protocol = match[1].toLowerCase() === "https" ? "wss" : "ws";
  return `${protocol}://${match[2]}/socket.io/?EIO=4&transport=websocket`;
}

/** 客户端握手包：带游客令牌连接默认 namespace */
export function buildSocketIoConnectPacket(token: string): string {
  return `40${JSON.stringify({ token })}`;
}

/** 回应服务端 Engine.IO ping（带 payload 时原样回显，兼容 `2probe`） */
export function buildEnginePongPacket(payload = ""): string {
  return `3${payload}`;
}

export type ConsumerSocketFrame =
  | { kind: "open"; sid?: string; pingInterval: number; pingTimeout: number }
  | { kind: "ping"; payload: string }
  | { kind: "pong" }
  | { kind: "connect"; sid?: string }
  | { kind: "connect_error"; message: string }
  | { kind: "event"; event: string; payload: unknown }
  | { kind: "disconnect" }
  | { kind: "ignored" };

const DEFAULT_PING_INTERVAL = 25_000;
const DEFAULT_PING_TIMEOUT = 20_000;

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parseSocketPacket(packet: string): ConsumerSocketFrame {
  if (!packet) return { kind: "ignored" };

  switch (packet[0]) {
    case "0": {
      const record = asRecord(parseJson(packet.slice(1)));
      return {
        kind: "open",
        sid: typeof record?.sid === "string" ? record.sid : undefined,
        pingInterval:
          typeof record?.pingInterval === "number" ? record.pingInterval : DEFAULT_PING_INTERVAL,
        pingTimeout:
          typeof record?.pingTimeout === "number" ? record.pingTimeout : DEFAULT_PING_TIMEOUT,
      };
    }
    case "2":
      return { kind: "ping", payload: packet.slice(1) };
    case "3":
      return { kind: "pong" };
    case "4":
      break;
    default:
      return { kind: "ignored" };
  }

  const sioType = packet[1];
  switch (sioType) {
    case "0": {
      const record = asRecord(parseJson(packet.slice(2)));
      return { kind: "connect", sid: typeof record?.sid === "string" ? record.sid : undefined };
    }
    case "1":
      return { kind: "disconnect" };
    case "2": {
      const parsed = parseJson(packet.slice(2));
      if (!Array.isArray(parsed) || typeof parsed[0] !== "string") return { kind: "ignored" };
      return { kind: "event", event: parsed[0], payload: parsed[1] };
    }
    case "4": {
      const record = asRecord(parseJson(packet.slice(2)));
      return {
        kind: "connect_error",
        message: typeof record?.message === "string" ? record.message : "CONNECT_ERROR",
      };
    }
    default:
      return { kind: "ignored" };
  }
}

/**
 * 解析一整帧服务端文本：Engine.IO 允许一个 WebSocket 帧内用 `\x1e` 拼接多个包
 * （例如批量事件或心跳 + 事件同帧），逐包解析避免丢失后续事件。
 */
export function parseConsumerSocketFrames(raw: string): ConsumerSocketFrame[] {
  if (!raw) return [];
  return raw
    .split("\x1e")
    .filter((packet) => packet.length > 0)
    .map(parseSocketPacket);
}

/** 解析单包/取一帧中的首个包（兼容旧调用；完整处理请用 parseConsumerSocketFrames） */
export function parseConsumerSocketFrame(raw: string): ConsumerSocketFrame {
  return parseConsumerSocketFrames(raw)[0] ?? { kind: "ignored" };
}
