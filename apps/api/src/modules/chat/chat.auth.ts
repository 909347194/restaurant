/**
 * 门店群权限口径（文字 / 图片 / 语音对讲 / 已读共用）：
 * - 读：门店数据范围（resolveStoreScope）覆盖该门店即可；
 * - 写：本店在职员工且数据范围可写；或总部职能域（ROLE_DEFINITIONS.domain = HQ，可在数据范围内任意门店群发言）；
 * - 发送人姓名/角色以服务端当前账号为准，不信任客户端传值。
 *
 * 独立成文件是为了让 HTTP service 与 Socket 网关共用同一套鉴权而不产生循环依赖。
 */
import { ERROR_CODES, isHqRole } from "@restaurant/shared";
import { getContext, type RequestContext } from "../../core/context/als.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { getAuthState } from "../employee/employee.service.js";
import { storeRepo } from "../store/store.repo.js";
import { resolveStoreScope } from "../store/store.scope.js";

/** 该登录者是否属于这家门店（挂门店或挂该门店的组织节点） */
export function isMemberOfStore(
  ctx: RequestContext,
  store: { id: string; orgUnitId: string },
): boolean {
  if (ctx.storeId && ctx.storeId === store.id) return true;
  if (ctx.orgUnitId && ctx.orgUnitId === store.orgUnitId) return true;
  return false;
}

/** 是否总部职能域（按角色域判定：新增总部职能角色自动生效，不列角色码） */
export function isHeadquartersAccount(ctx: RequestContext): boolean {
  return (ctx.roles ?? []).some((role) => isHqRole(role));
}

/** 能否在该门店群发言：总部职能域可跨店发言；门店账号需本店在职 + 数据范围可写 */
export function canSendInStore(
  ctx: RequestContext,
  store: { id: string; orgUnitId: string },
  scope: { dataScopeWritable: boolean },
): boolean {
  if (isHeadquartersAccount(ctx)) return true;
  return scope.dataScopeWritable && isMemberOfStore(ctx, store);
}

/**
 * 发言鉴权（文字/图片/语音共用的完整校验），通过后返回服务端可信的发送人快照。
 * 依赖 ALS 上下文，调用方须在 HTTP 鉴权中间件或 Socket `withIdentity` 内执行。
 */
export async function resolveStoreChatSender(storeId: string): Promise<{
  userId: string;
  senderName: string;
  senderRoles: string[];
}> {
  const ctx = getContext();
  if (!ctx.userId) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "未登录", 401);
  const scope = await resolveStoreScope();
  if (!scope.storeIds.includes(storeId)) {
    throw new BusinessError(ERROR_CODES.FORBIDDEN, "无权访问该门店", 403);
  }
  const store = await storeRepo.findById(storeId);
  if (!store) throw new BusinessError(ERROR_CODES.NOT_FOUND, "门店不存在", 404);
  // 总部职能域可跨店发言（聊天不是业务数据写，不受财务只读限制；白名单范围仍由上面的 scope 校验收口）；
  // 门店账号需本店在职 + 数据范围可写
  if (!isHeadquartersAccount(ctx)) {
    if (!scope.dataScopeWritable) {
      throw new BusinessError(ERROR_CODES.FORBIDDEN, "当前账号为只读权限，不能在门店群发言", 403);
    }
    if (!isMemberOfStore(ctx, store)) {
      throw new BusinessError(ERROR_CODES.FORBIDDEN, "只有本店在职员工可以在门店群发言", 403);
    }
  }
  const state = await getAuthState(ctx.userId);
  if (!state || state.status !== "ACTIVE") {
    throw new BusinessError(ERROR_CODES.FORBIDDEN, "仅在职员工可以在门店群发言", 403);
  }
  return {
    userId: ctx.userId,
    senderName: state.authUser.name,
    senderRoles: [...state.authUser.roles],
  };
}