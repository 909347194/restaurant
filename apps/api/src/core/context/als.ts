import { AsyncLocalStorage } from "node:async_hooks";
import type { ConsumerClientPlatform, RoleCode } from "@restaurant/shared";
import type { AccessTokenSource } from "../auth/jwt.js";

/**
 * ALS 请求上下文：requestId / userId / identityType / storeId / orgUnitId / scopeStoreIds / roles / permissions。
 * 全系统身份单一来源——Agent 工具、HTTP、BullMQ worker 共用；service 不碰 req/res。
 * JWT 只装身份不装权限；roles/permissions 由服务端按身份查表后注入（架构 7.3）。
 */
export interface RequestContext {
  requestId: string;
  userId?: string;
  identityType?: "customer" | "employee";
  /** 员工所属门店（老归属，优先） */
  storeId?: string;
  /** 员工所属组织节点（新归属；storeId 为空时按子树授权） */
  orgUnitId?: string;
  /** 财务专属可见门店白名单；空表示全店 */
  scopeStoreIds?: string[];
  roles?: RoleCode[];
  permissions?: Set<string>;
  /** 是否仍在使用初始密码（后端硬拦业务接口用，防止绕过前端守卫） */
  mustChangePassword?: boolean;
  /** access token 来源标记（桌面端会话 = desktop-workbench；web 登录令牌无此字段） */
  tokenSource?: AccessTokenSource;
  /**
   * App 内嵌后厨看板令牌锁定的门店（kds 模块 authenticateKdsOrEmbed 注入）。
   * 有值时必须严格等于请求的 storeId，避免门店组织子树被误当成可看多店。
   */
  kdsEmbedStoreId?: string;
  /** 顾客游客身份（consumer 模块 authenticateGuest 注入；与员工 userId 互斥） */
  guestId?: string;
  guestSessionId?: string;
  /** 门店咨询线程 id（authenticateStoreInquiry 注入；与 guestSessionId 互斥，不参与点单） */
  guestInquiryThreadId?: string;
  /** 顾客登录会员 id：会话令牌 mid（游客鉴权）或账号令牌 sub（会员鉴权） */
  memberId?: string;
  /** 顾客会话渠道（来自会话令牌 channel；旧令牌默认 H5） */
  guestChannel?: ConsumerClientPlatform;
  /**
   * 代客员工（员工换票兑换来的游客令牌才有）。
   * 有值 = 代客单：订单 source=STAFF、created_by=该员工，且免门店「顾客扫码点单」总开关。
   */
  guestStaffId?: string;
  guestStaffName?: string;
}

export const als = new AsyncLocalStorage<RequestContext>();

export function getContext(): RequestContext {
  return als.getStore() ?? { requestId: "no-context" };
}
