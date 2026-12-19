/**
 * 打印桥配置归一化（纯函数，不依赖 Electron，可单测）：
 * 补 clientId、按 code 去重打印机绑定、过滤非法枚举值，避免脏配置进入运行态。
 */
import { randomUUID } from "node:crypto";
import { DEFAULT_BRIDGE_CONFIG, type BridgeConfig } from "@ipc/ipc";
import {
  DEFAULT_PRINT_ENCODING,
  PRINTER_PAPER_WIDTHS,
  PRINTER_TRANSPORTS,
  type LocalPrinterBinding,
  type PrinterPaperWidth,
  type PrinterTransport,
} from "@ipc/print-options";

export function normalizePrinterBinding(raw: Partial<LocalPrinterBinding>): LocalPrinterBinding | null {
  const code = typeof raw.code === "string" ? raw.code.trim().slice(0, 40) : "";
  if (!code) return null;
  const transport = PRINTER_TRANSPORTS.includes(raw.transport as PrinterTransport)
    ? (raw.transport as PrinterTransport)
    : "NETWORK";
  const paperWidth = PRINTER_PAPER_WIDTHS.includes(raw.paperWidth as PrinterPaperWidth)
    ? (raw.paperWidth as PrinterPaperWidth)
    : 80;
  const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim().slice(0, 64) : code;
  const address = typeof raw.address === "string" ? raw.address.trim().slice(0, 128) : "";
  const profileId = typeof raw.profileId === "string" ? raw.profileId.trim().slice(0, 64) : "";
  const encoding =
    typeof raw.encoding === "string" && raw.encoding.trim()
      ? raw.encoding.trim().slice(0, 32)
      : DEFAULT_PRINT_ENCODING;
  return { code, name, transport, address, paperWidth, profileId, encoding };
}

/** 归一化配置：补 clientId、去重打印机编码、过滤非法项 */
export function normalizeBridgeConfig(
  raw: Partial<BridgeConfig> | undefined,
  defaults: { serverUrl?: string; clientId?: string } = {},
): BridgeConfig {
  const serverUrl =
    (typeof raw?.serverUrl === "string" && raw.serverUrl.trim().replace(/\/+$/, "")) ||
    defaults.serverUrl ||
    DEFAULT_BRIDGE_CONFIG.serverUrl;
  const clientId =
    (typeof raw?.clientId === "string" && raw.clientId.trim().slice(0, 64)) ||
    defaults.clientId ||
    randomUUID();
  const seen = new Set<string>();
  const printers: LocalPrinterBinding[] = [];
  if (Array.isArray(raw?.printers)) {
    for (const item of raw.printers) {
      const binding = normalizePrinterBinding(item as Partial<LocalPrinterBinding>);
      if (!binding || seen.has(binding.code)) continue;
      seen.add(binding.code);
      printers.push(binding);
    }
  }
  return { serverUrl, clientId, printers };
}
