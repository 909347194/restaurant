/**
 * packages/agent —— Agent 运行时与工具封装（见《AI Agent 设计》）。
 * 约定：权限单一来源在后端，Agent 工具调用后端接口、不绕过 ctx.permissions；
 * 后端入口在 apps/api/src/modules/agent/，本包只放运行时。
 */
export const AGENT_PACKAGE_READY = true;
