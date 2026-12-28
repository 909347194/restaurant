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
  /** 大屏展示配置变更（店长在收银台改轮换/显示设置后，同店所有大屏即时重取配置，无需刷新） */
  KDS_CONFIG_CHANGED: "kds:config:changed",
  /** 连接确认（服务端在鉴权 + 加入 Room 后回推） */
  READY: "socket:ready",
  /** 下发打印任务（云端 → 门店 Electron，按门店 Room 广播，客户端按 printerId/clientId 过滤） */
  PRINT_TASK_DISPATCH: "print:task:dispatch",
  /**
   * 待打任务提示（云端 → 本店 Room，经 Redis Adapter 跨实例到达）：
   * 业务侧落了 PENDING 打印任务后广播，打印桥收到后重新 register 拉取；提示不改任务状态。
   */
  PRINT_TASK_HINT: "print:task:hint",
  /** 顾客端：共享购物车变更（同桌全员） */
  CONSUMER_CART_UPDATED: "consumer:cart:updated",
  /** 顾客端：桌会话状态/汇总变更（开台/结账/清台/reopen/售后） */
  CONSUMER_SESSION_UPDATED: "consumer:session:updated",
  /** 顾客端：订单状态变更（收款/制作/完成/取消/划菜退款） */
  CONSUMER_ORDER_UPDATED: "consumer:order:updated",
  /** 顾客端：门店菜单变更（改价/沽清/上下架），前端失效重拉 */
  CONSUMER_MENU_CHANGED: "consumer:menu:changed",
  /** 顾客端：门店公开配置/基础资料变更（主题/模板/公告/开关/名称/地址等），全平台顾客壳同步刷新 */
  CONSUMER_STORE_UPDATED: "consumer:store:updated",
  /** 门店员工端：顾客自助新下单（desktop 提醒 + 刷新） */
  CONSUMER_ORDER_CREATED: "consumer:order:created",
  /**
   * 门店员工端：本店桌会话状态变更（开台/换桌/结账/清台/并台/闲置释放）→ store:{storeId}。
   * 员工端现场大盘据此失效桌态与桌会话查询，替代固定轮询；仅本店员工 Room，无跨店泄露。
   */
  STORE_SESSION_UPDATED: "store:session:updated",
  /**
   * 门店员工端：本店外带单新增/收款/制作/取消/上菜变更 → store:{storeId}。
   * 外带单不挂桌会话，走 STORE_SESSION_UPDATED 语义不合；门店现场「外带」区据此即时刷新。
   */
  STORE_TAKEOUT_UPDATED: "store:takeout:updated",
  /** 门店员工端：门店群新消息（广播给同店在线员工，对讲机式即时群聊） */
  STORE_CHAT_MESSAGE: "store:chat:message",
  /** 门店员工端：门店群语音对讲（瞬时广播，不落库；刷新/重进即消失） */
  STORE_CHAT_VOICE: "store:chat:voice",
  /** 门店员工端：图片原图后台上传完成（只通知客户端补 originalUrl，不算新消息/不触发未读） */
  STORE_CHAT_IMAGE_ORIGINAL: "store:chat:image-original",
  /** 顾客端：本桌聊天新消息（本桌顾客新消息同步给同桌其他设备；员工回复本桌）→ consumer-session:{sessionId} */
  CONSUMER_CHAT_MESSAGE: "consumer:chat:message",
  /** 顾客端：本桌聊天会话已关闭（清台 CLOSED / 超时 ABANDONED）→ consumer-session:{sessionId} */
  CONSUMER_CHAT_CLOSED: "consumer:chat:closed",
  /** 门店员工端：顾客桌台聊天有新消息（顾客新消息 / 员工回复）→ store:{storeId} */
  STORE_GUEST_CHAT_MESSAGE: "store:guest-chat:message",
  /** 门店员工端：顾客桌台会话关闭（线程从活跃列表移入已结束）→ store:{storeId} */
  STORE_GUEST_CHAT_CLOSED: "store:guest-chat:closed",
  /** 门店员工端：04:00 sweep 清空了本店部分已结束会话 → store:{storeId} */
  STORE_GUEST_CHAT_RESET: "store:guest-chat:reset",
  /** 顾客端：04:00 sweep 清空了本桌旧会话缓存 → consumer-session:{sessionId} */
  CONSUMER_CHAT_RESET: "consumer:chat:reset",
  /** 门店员工端：门店咨询有新消息（顾客新消息 / 员工回复）→ store:{storeId} */
  STORE_INQUIRY_CHAT_MESSAGE: "store:inquiry-chat:message",
  /** 顾客端：本咨询线程有新消息 → consumer-inquiry:{threadId} */
  /**
   * 门店员工端：本店某北京自然日日结锁定/反结 → store:{storeId}。
   * 前厅据此同步常驻横幅与收款/售后前置拦截，避免门店改了才发现被锁；只带状态摘要，不含金额/审计。
   */
  SETTLEMENT_LOCK_CHANGED: "settlement:lock:changed",
  /**
   * 总部/门店：门店新建采购单（DRAFT）→ store:{storeId}。
   * 总部待办中心按数据范围订阅门店 Room，收到即刷新待核对计数并提示。
   */
  PURCHASE_CREATED: "purchase:created",
  /**
   * 门店员工端：采购单已被管理端核对入库（APPROVED）→ store:{storeId}。
   * 门店建单后据此收到审核回音，刷新采购单列表与库存台账。
   */
  PURCHASE_APPROVED: "purchase:approved",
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
  /** 门店员工端发送语音对讲（服务端鉴权、校验后只向同店其他在线连接广播，不落库；ack 回执 message id） */
  STORE_CHAT_VOICE_SEND: "store:chat:voice:send",
} as const);
export type SocketClientEvent = (typeof SOCKET_CLIENT_EVENTS)[keyof typeof SOCKET_CLIENT_EVENTS];

/** 门店 Room 名前缀：最终 room = `${SOCKET_ROOM_PREFIX}${storeId}` */
export const SOCKET_ROOM_PREFIX = "store:";
export function storeRoom(storeId: string): string {
  return `${SOCKET_ROOM_PREFIX}${storeId}`;
}

/**
 * KDS 只读专属 Room：App 内嵌后厨看板（只读会话）只加入这里，
 * 不加入门店员工 Room——门店 Room 还会广播群语音/打印提示等，KDS 看板不需要也不该收到。
 */
export const KDS_STORE_ROOM_PREFIX = "kds-store:";
export function kdsStoreRoom(storeId: string): string {
  return `${KDS_STORE_ROOM_PREFIX}${storeId}`;
}

/** 打印客户端 Room 前缀：按常开电脑标识精确路由，避免同店多机重复出单 */
export const PRINT_CLIENT_ROOM_PREFIX = "print-client:";
export function printClientRoom(clientId: string): string {
  return `${PRINT_CLIENT_ROOM_PREFIX}${clientId}`;
}

/** 顾客桌会话 Room：同一桌所有游客只订阅本会话实时事件 */
export const CONSUMER_SESSION_ROOM_PREFIX = "consumer-session:";
export function consumerSessionRoom(sessionId: string): string {
  return `${CONSUMER_SESSION_ROOM_PREFIX}${sessionId}`;
}

/** 顾客门店 Room：只接收菜单变更等公开只读事件（不含任何员工/KDS 数据） */
export const CONSUMER_STORE_ROOM_PREFIX = "consumer-store:";
export function consumerStoreRoom(storeId: string): string {
  return `${CONSUMER_STORE_ROOM_PREFIX}${storeId}`;
}

/** 顾客门店咨询 Room：只接收本人咨询线程的新消息，不加入门店员工 Room */
export const CONSUMER_INQUIRY_ROOM_PREFIX = "consumer-inquiry:";
export function consumerInquiryRoom(threadId: string): string {
  return `${CONSUMER_INQUIRY_ROOM_PREFIX}${threadId}`;
}

/** KDS 实时事件 payload 里携带的最小工单摘要（前端据此 invalidate 或直接更新） */
export interface KdsTicketEventPayload {
  storeId: string;
  orderId: string;
  orderNo: string;
  status: "PAID" | "PREPARING" | "COMPLETED";
}

/** KDS 配置变更事件 payload（仅带门店与时间，客户端收到后重新 GET /kds/config） */
export interface KdsConfigEventPayload {
  storeId: string;
  at: string;
}

/** 顾客端：共享购物车变更事件载荷（前端收到后刷新购物车/会话） */
export interface ConsumerCartEventPayload {
  storeId: string;
  sessionId: string;
  version: number;
  /** 触发本次变更的游客标识（壳层据此区分「我」与「同桌」） */
  actorGuestId?: string | null;
  /** 变更来源：普通购物车操作 / 同桌提交订单后清空 */
  reason?: "CART_CHANGED" | "ORDER_SUBMITTED";
}

/** 顾客端：桌会话状态变更载荷 */
export interface ConsumerSessionEventPayload {
  storeId: string;
  sessionId: string;
  status: "OPEN" | "SETTLED" | "CLOSED" | "ABANDONED";
  actorGuestId?: string | null;
  /** 变更来源：顾客自助起菜（同桌提示用） */
  reason?: "CALL_UP";
}

/** 顾客端：订单状态变更载荷 */
export interface ConsumerOrderEventPayload {
  storeId: string;
  sessionId: string;
  orderId: string;
  orderNo: string;
  status: "CREATED" | "PAID" | "PREPARING" | "COMPLETED" | "CANCELLED";
  actorGuestId?: string | null;
}

/** 顾客端：菜单变更载荷 */
export interface ConsumerMenuEventPayload {
  storeId: string;
  at: string;
}

/** 门店群图片原图就绪事件载荷：客户端据此把对应消息的 originalUrl 补成服务端原图地址 */
export interface StoreChatImageOriginalPayload {
  storeId: string;
  messageId: string;
  originalUrl: string;
}

/** 门店群语音对讲发送 ack：成功返回服务端生成的 id 与时间，失败给出可读原因 */
export interface StoreChatVoiceSendAck {
  ok: boolean;
  id?: string;
  createdAt?: string;
  error?: string;
}

/** 门店员工端：门店群新消息载荷（与 storeChatMessageSchema 同构） */
export interface StoreChatMessageEventPayload {
  id: string;
  storeId: string;
  senderId: string;
  senderName: string;
  senderRoles: string[];
  content: string;
  clientMsgId: string;
  createdAt: string;
}

/** 门店员工端（desktop）：顾客自助新订单提醒载荷 */
export interface ConsumerOrderCreatedEventPayload {
  storeId: string;
  sessionId: string;
  tableId: string | null;
  tableName: string | null;
  orderId: string;
  orderNo: string;
  itemCount: number;
  totalAmount: number;
  source: "STAFF" | "CUSTOMER_QR" | "CUSTOMER_MINI";
}

/** 顾客端：本桌聊天新消息载荷（与本桌状态同构；客户端按 id + clientMsgId 去重） */
export interface ConsumerChatMessageEventPayload {
  storeId: string;
  sessionId: string;
  message: GuestChatEventMessage;
}

/** 事件里的消息摘要：与 guestChatMessageSchema 同构（此处用结构化类型避免 constants → schemas 循环依赖） */
export interface GuestChatEventMessage {
  id: string;
  senderType: "GUEST" | "STAFF" | "SYSTEM";
  senderName: string | null;
  senderRoles: string[];
  kind: "TEXT" | "IMAGE";
  content: string | null;
  media: { id: string; mime: string; width: number | null; height: number | null } | null;
  replyTo: {
    id: string;
    kind: "TEXT" | "IMAGE";
    content: string | null;
    mediaId: string | null;
  } | null;
  clientMsgId: string;
  seq?: number;
  createdAt: string;
}

/** 顾客端：本桌聊天会话关闭载荷 */
export interface ConsumerChatClosedEventPayload {
  storeId: string;
  sessionId: string;
  status: "CLOSED" | "ABANDONED";
  closedAt: string;
}

/** 员工端：04:00 sweep 后清空缓存事件载荷 */
export interface StoreGuestChatResetEventPayload {
  storeId: string;
  dayKey: string;
  resetEpoch: number;
  removedSessionIds: string[];
  removedClosedAt: string;
}

/** 顾客端：会话被 sweep 清理后通知客户端丢弃缓存 */
export interface ConsumerChatResetEventPayload {
  storeId: string;
  sessionId: string;
  dayKey: string;
  resetEpoch: number;
}

/** 日结锁定/反结事件载荷（最小信息；不含金额与审计明细） */
export interface SettlementLockChangedEventPayload {
  storeId: string;
  bizDate: string;
  status: "LOCKED" | "OPEN";
  lockedAt: string | null;
  lockedByName: string | null;
  unlockedByName: string | null;
  at: string;
}

/** 采购单新建事件载荷（仅对待办提示，不含明细） */
export interface PurchaseCreatedEventPayload {
  storeId: string;
  purchaseOrderId: string;
  orderNo: string;
  operatorName: string;
  totalAmount: number;
  at: string;
}

/** 采购单审核入库事件载荷（门店建单后的往返回音） */
export interface PurchaseApprovedEventPayload {
  storeId: string;
  purchaseOrderId: string;
  orderNo: string;
  approvedByName: string;
  at: string;
}
