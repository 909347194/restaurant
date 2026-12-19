/**
 * 本地硬件状态：把驱动层状态（在线/缺纸/开盖/错误）归并为设备表 status 口径，
 * 供心跳回传云端、渲染层预警「后厨机缺纸」。
 */
import type { PrintDeviceStatus } from "@restaurant/shared";
import type { DriverStatus } from "./types";
import type { LocalPrinterStatus } from "@ipc/ipc";

export function toLocalPrinterStatus(status: DriverStatus): LocalPrinterStatus {
  return {
    online: status.online,
    paperOut: status.paperOut,
    coverOpen: status.coverOpen,
    error: status.error,
    checkedAt: status.checkedAt,
  };
}

export const INITIAL_PRINTER_STATUS: LocalPrinterStatus = {
  online: false,
  paperOut: false,
  coverOpen: false,
  error: null,
  checkedAt: null,
};

/** 设备状态归并：缺纸优先（前台最需要预警），其次开盖/错误，再判离线 */
export function deriveDeviceStatus(printer: LocalPrinterStatus): PrintDeviceStatus {
  if (printer.paperOut) return "NO_PAPER";
  if (printer.coverOpen || printer.error) return "ERROR";
  if (!printer.online) return "OFFLINE";
  return "ONLINE";
}
