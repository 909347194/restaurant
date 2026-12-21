/**
 * 门店工作台（店长工作台 / 厨师长工作台）独立窗口壳适配（与 kds.adapter 同范式）：
 *
 * - 凭证：auth:bootstrap 签发的短期 access token + 门店/角色/权限码，进内存，不落盘、不持有 refresh token；
 * - 准入：用主/渲染共用的 checkManagerWindowAccess 做三重门禁，未通过不污染会话；
 * - HTTP：独立 axios 实例（不碰收银台 session/refresh 流程），401 重新 bootstrap 再重试一次；
 * - API：注入设备 client 复用 store / dish 的工厂，路径与拆包语义与主窗口完全一致。
 */
import axios, { type AxiosRequestConfig } from "axios";
import { reactive } from "vue";
import {
  API_VERSION,
  SUCCESS_CODE,
  type ApiResponse,
  type PermissionCode,
  type RoleCode,
} from "@restaurant/shared";
import { checkManagerWindowAccess, type WorkbenchKind } from "@ipc/manager-gate";
import type { HttpClient } from "@/api/http";
import { desktop } from "@/shared/bridge";
import { createDishApi } from "./dish.api";
import { createStoreApi } from "./store.api";

const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? "").replace(/\/+$/, "");
const BASE_URL = `${API_BASE}/api/${API_VERSION}`;

/** 门店工作台设备会话：仅内存，窗口关闭即丢；reactive 让视图 computed 响应 bootstrap 填充 */
export const managerDevice = reactive({
  token: "",
  storeId: "",
  name: "",
  employeeNo: "",
  /** 工作台形态：店长/经理=manager（店长工作台）；厨师长/副厨师长=chef（厨师长工作台） */
  workbench: "" as WorkbenchKind | "",
  roles: [] as RoleCode[],
  permissions: [] as PermissionCode[],
});

export interface ManagerBootstrapResult {
  ok: boolean;
  reason?: string;
}

/** 向主进程取短期设备凭证；门禁不通过则不写内存会话，返回可读原因 */
export async function bootstrapManagerDevice(): Promise<ManagerBootstrapResult> {
  const result = await desktop.auth.bootstrap();
  const gate = checkManagerWindowAccess(result.token, result.identity);
  if (!gate.ok) return { ok: false, reason: gate.reason };
  const identity = result.identity!;
  managerDevice.token = result.token!;
  managerDevice.storeId = gate.storeId;
  managerDevice.workbench = gate.workbench;
  managerDevice.name = identity.name;
  managerDevice.employeeNo = identity.employeeNo;
  managerDevice.roles = [...identity.roles];
  managerDevice.permissions = [...identity.permissions];
  return { ok: true };
}

/** 独立 client：401 时用新设备凭证重试一次，失败则不无限续期 */
const client = axios.create({ baseURL: BASE_URL, timeout: 15_000 });

client.interceptors.request.use((config) => {
  if (managerDevice.token) config.headers.set("Authorization", `Bearer ${managerDevice.token}`);
  return config;
});

client.interceptors.response.use(
  (res) => {
    const envelope = res.data as Partial<ApiResponse<unknown>> | undefined;
    if (envelope && typeof envelope.code === "number" && "data" in envelope) {
      if (envelope.code === SUCCESS_CODE) {
        res.data = envelope.data;
        return res;
      }
      return Promise.reject(new Error(envelope.message || "请求失败"));
    }
    return res;
  },
  async (err) => {
    const original = err.config as (AxiosRequestConfig & { _managerRetried?: boolean }) | undefined;
    if (err.response?.status === 401 && original && !original._managerRetried) {
      original._managerRetried = true;
      const renewed = await bootstrapManagerDevice();
      if (renewed.ok) {
        original.headers = {
          ...(original.headers ?? {}),
          Authorization: `Bearer ${managerDevice.token}`,
        };
        return client.request(original);
      }
    }
    return Promise.reject(err);
  },
);

export const managerHttp: HttpClient = {
  get: <T>(url: string, config?: AxiosRequestConfig) => client.get<T>(url, config).then((r) => r.data),
  post: <T>(url: string, body?: unknown, config?: AxiosRequestConfig) =>
    client.post<T>(url, body, config).then((r) => r.data),
  patch: <T>(url: string, body?: unknown, config?: AxiosRequestConfig) =>
    client.patch<T>(url, body, config).then((r) => r.data),
  put: <T>(url: string, body?: unknown, config?: AxiosRequestConfig) =>
    client.put<T>(url, body, config).then((r) => r.data),
  delete: <T>(url: string, config?: AxiosRequestConfig) => client.delete<T>(url, config).then((r) => r.data),
};

export const managerDishApi = createDishApi(managerHttp);
export const managerStoreApi = createStoreApi(managerHttp);
