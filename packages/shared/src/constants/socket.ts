/**
 * Socket.IO 实时通道契约（前后端单一事实源）。
 * 架构依据：《系统架构设计》§2/§7.2/§8.3/§9——KDS 接单 <1s、按门店 Room 隔离。
 */

/** 服务端 → 客户端的事件名 */
export const SOCKET_EVENTS = Object.freeze({
  /** 新订单待制作（收款成功后推送给门店 KDS） */
  KDS_TICKET_NEW: "kds:ticket:new",
  /** 工单状态变更（接单/完成，广播给同店所有 KDS 大屏） */
  KDS_TICKET_CHANGED: "kds:ticket:changed",
  /** 连接确认（服务端在鉴权 + 加入 Room 后回推） */
  READY: "socket:ready",
  /** 下发打印任务（云端 → 门店 Electron，按门店 Room 广播，客户端按 printerId/clientId 过滤） */
  PRINT_TASK_DISPATCH: "print:task:dispatch",
} as const);
export type SocketEvent = (typeof SOCKET_EVENTS)[keyof typeof SOCKET_EVENTS];

/** 客户端 → 服务端的事件名 */
export const SOCKET_CLIENT_EVENTS = Object.freeze({
  /** 跨店账号（超管/财务）切换订阅的门店，服务端二次校验数据范围 */
  JOIN_STORE: "socket:join-store",
  /** 门店 Electron 注册打印客户端，服务端校验门店后返回待下发的 PENDING 任务（重连补发） */
  REGISTER_PRINT_CLIENT: "print:client:register",
  /** 门店 Electron 回报打印结果（按 taskNo 幂等推进状态机） */
  PRINT_TASK_ACK: "print:task:ack",
} as const);
export type SocketClientEvent = (typeof SOCKET_CLIENT_EVENTS)[keyof typeof SOCKET_CLIENT_EVENTS];

/** 门店 Room 名前缀：最终 room = `${SOCKET_ROOM_PREFIX}${storeId}` */
export const SOCKET_ROOM_PREFIX = "store:";
export function storeRoom(storeId: string): string {
  return `${SOCKET_ROOM_PREFIX}${storeId}`;
}

/** 打印客户端 Room 前缀：按常开电脑标识精确路由，避免同店多机重复出单 */
export const PRINT_CLIENT_ROOM_PREFIX = "print-client:";
export function printClientRoom(clientId: string): string {
  return `${PRINT_CLIENT_ROOM_PREFIX}${clientId}`;
}

/** KDS 实时事件 payload 里携带的最小工单摘要（前端据此 invalidate 或直接更新） */
export interface KdsTicketEventPayload {
  storeId: string;
  orderId: string;
  orderNo: string;
  status: "PAID" | "PREPARING" | "COMPLETED";
}
