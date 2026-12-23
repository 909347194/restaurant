/**
 * auth 业务逻辑：登录、刷新（轮换）、登出、当前身份。
 * 令牌模型：
 * - access token：JWT HS256，短期（15 分钟），只装身份（sub + tokenVersion），
 *   桌面端登录会话家族（refresh_tokens.client=desktop-cashier）额外带来源标记 src=desktop-workbench；
 * - refresh token：高熵随机串，仅 HttpOnly Cookie 传递，库中只存 sha256 哈希；
 * - 刷新即轮换：旧 refresh token 立即吊销并下发新 Cookie；
 * - 员工停用/注销/重置密码后 token_version 递增，旧 access/refresh 全部失效。
 */
import {
  ERROR_CODES,
  LOGIN_CLIENT,
  type AuthUser,
  type ChangePasswordInput,
  type LoginClient,
  type LoginInput,
  type LoginResult,
} from "@restaurant/shared";
import { randomUUID } from "node:crypto";
import { BusinessError } from "../../core/errors/business.error.js";
import { REFRESH_TOKEN_TTL_MS } from "../../core/auth/refresh-token.cookie.js";
import { ACCESS_TOKEN_SOURCE, signAccessToken, type AccessTokenSource } from "../../core/auth/jwt.js";
import { verifyPassword } from "../../core/auth/password.js";
import { generateRefreshToken, hashRefreshToken } from "../../core/auth/refresh-token.js";
import {
  changeOwnPassword,
  findAccountForLogin,
  getAuthState,
} from "../employee/employee.service.js";
import { loadPermissions } from "../rbac/rbac.service.js";
import { authRepo } from "./auth.repo.js";

export interface IssuedSession {
  accessToken: string;
  refreshToken: string;
  user: AuthUser;
}

function invalidRefresh(): BusinessError {
  return new BusinessError(ERROR_CODES.REFRESH_TOKEN_INVALID, "登录已失效，请重新登录", 401);
}

/** 登录客户端归一：只认已登记的来源客户端，其余一律按 web（无来源标记） */
function normalizeLoginClient(raw: string | undefined): LoginClient {
  if (raw === LOGIN_CLIENT.DESKTOP_CASHIER) return LOGIN_CLIENT.DESKTOP_CASHIER;
  if (raw === LOGIN_CLIENT.MOBILE_APP) return LOGIN_CLIENT.MOBILE_APP;
  return LOGIN_CLIENT.WEB;
}

/** 会话家族来源 → access token 来源声明：web 家族不带 src（返回 undefined） */
function accessTokenSourceOf(client: LoginClient): AccessTokenSource | undefined {
  if (client === LOGIN_CLIENT.DESKTOP_CASHIER) return ACCESS_TOKEN_SOURCE.DESKTOP_WORKBENCH;
  if (client === LOGIN_CLIENT.MOBILE_APP) return ACCESS_TOKEN_SOURCE.MOBILE_APP;
  return undefined;
}

interface RefreshTokenValues {
  employeeId: string;
  familyId: string;
  tokenHash: string;
  tokenVersion: number;
  expiresAt: Date;
  client: string;
}

interface NewSession {
  accessToken: string;
  refreshToken: string;
  tokenValues: RefreshTokenValues;
}

/**
 * 生成一对令牌（不落库）：access token 返回给调用方，refresh token 由 controller 写入 HttpOnly Cookie。
 * familyId 用于重放检测——同一会话家族的 token 由登录签发、刷新时沿用。
 */
function buildSession(
  employeeId: string,
  tokenVersion: number,
  familyId: string = randomUUID(),
  client: LoginClient = LOGIN_CLIENT.WEB,
): NewSession {
  // 来源标记只由服务端按会话家族来源写入：桌面端家族（desktop-cashier）带 desktop-workbench，
  // 员工 App 家族（mobile-app）带 mobile-app；web 家族不写 src（载荷保持原样）；
  // 刷新沿用家族来源，不能在中途被客户端改写。
  const source = accessTokenSourceOf(client);
  const accessToken = signAccessToken(employeeId, tokenVersion, source ? { source } : undefined);
  const refreshToken = generateRefreshToken();
  return {
    accessToken,
    refreshToken,
    tokenValues: {
      employeeId,
      familyId,
      tokenHash: hashRefreshToken(refreshToken),
      tokenVersion,
      expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_MS),
      client,
    },
  };
}

async function issueSession(
  employeeId: string,
  tokenVersion: number,
  familyId: string = randomUUID(),
  client: LoginClient = LOGIN_CLIENT.WEB,
): Promise<{
  accessToken: string;
  refreshToken: string;
}> {
  const session = buildSession(employeeId, tokenVersion, familyId, client);
  await authRepo.insertToken(session.tokenValues);
  return { accessToken: session.accessToken, refreshToken: session.refreshToken };
}

/** 登录：工号 + 密码；停用/注销账号拒绝登录；不区分"工号不存在"与"密码错误"防枚举 */
export async function login(input: LoginInput): Promise<IssuedSession> {
  const account = await findAccountForLogin(input.employeeNo);
  if (!account) {
    throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "工号或密码错误", 401);
  }
  const ok = await verifyPassword(input.password, account.passwordHash);
  if (!ok) {
    throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "工号或密码错误", 401);
  }
  if (account.status === "DISABLED") {
    throw new BusinessError(ERROR_CODES.FORBIDDEN, "账户已停用，请联系管理员", 403);
  }
  if (account.status === "CANCELLED") {
    throw new BusinessError(ERROR_CODES.FORBIDDEN, "账户已注销，请联系管理员", 403);
  }

  const authState = await getAuthState(account.id);
  if (!authState) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "账号状态异常", 401);

  const client: LoginClient = normalizeLoginClient(input.client);
  const tokens = await issueSession(account.id, authState.tokenVersion, undefined, client);
  // 下发有效权限集供前端渲染菜单/守卫；后端鉴权仍以 ctx.permissions 为准（此字段仅展示用）
  const user = {
    ...authState.authUser,
    permissions: [
      ...(await loadPermissions(authState.authUser.roles, authState.permissionOverrides)),
    ],
  };
  const result: LoginResult = { accessToken: tokens.accessToken, user };
  return { ...result, refreshToken: tokens.refreshToken };
}

/** 刷新：校验 Cookie 中的 refresh token → 吊销旧会话 → 下发新一对令牌（轮换） */
export async function refresh(rawRefreshToken: string | null): Promise<{
  accessToken: string;
  refreshToken: string;
}> {
  if (!rawRefreshToken) throw invalidRefresh();

  const row = await authRepo.findByTokenHash(hashRefreshToken(rawRefreshToken));
  if (!row) throw invalidRefresh();

  // 重放检测：已吊销的 token 再次出现 = 旧 token 被窃后重放，
  // 立即吊销整个家族（连攻击者的新 token 与真会话一起失效），强制重新登录。
  if (row.revokedAt) {
    await authRepo.revokeFamily(row.familyId);
    throw invalidRefresh();
  }
  if (row.expiresAt.getTime() <= Date.now()) throw invalidRefresh();

  const authState = await getAuthState(row.employeeId);
  if (!authState || authState.status !== "ACTIVE" || authState.tokenVersion !== row.tokenVersion) {
    throw invalidRefresh();
  }

  // 正常轮换：条件吊销旧 token + 写新 token 在同一事务内完成，消除并发刷新双成功的窗口。
  // 若条件吊销失败（已被并发请求轮换），按旧 token 重放处理，吊销整个家族。
  const client: LoginClient = normalizeLoginClient(row.client);
  const session = buildSession(row.employeeId, authState.tokenVersion, row.familyId, client);
  const rotated = await authRepo.rotateToken(row.id, session.tokenValues);
  if (!rotated) {
    await authRepo.revokeFamily(row.familyId);
    throw invalidRefresh();
  }
  return { accessToken: session.accessToken, refreshToken: session.refreshToken };
}

/** 登出：吊销当前 refresh token（无 Cookie 也视为成功，幂等） */
export async function logout(rawRefreshToken: string | null): Promise<void> {
  if (!rawRefreshToken) return;
  const row = await authRepo.findByTokenHash(hashRefreshToken(rawRefreshToken));
  if (row) await authRepo.revokeById(row.id);
}

/** 当前登录身份 */
export async function me(employeeId: string): Promise<AuthUser> {
  const state = await getAuthState(employeeId);
  if (!state) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "登录已失效，请重新登录", 401);
  return {
    ...state.authUser,
    permissions: [...(await loadPermissions(state.authUser.roles, state.permissionOverrides))],
  };
}

/** 本人修改密码（委托 employee 模块） */
export async function changePassword(
  employeeId: string,
  input: ChangePasswordInput,
): Promise<void> {
  await changeOwnPassword(employeeId, input);
}
