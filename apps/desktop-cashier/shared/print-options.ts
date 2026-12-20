/**
 * 本机打印机选项（desktop 主进程与渲染层共用）。
 * 云端只认打印机编码（print_printers.code）与模板数据；物理连接参数（网口/USB/串口、
 * 纸宽、机型 profile、编码）属于门店本机事实，存在本机配置里，不进云端。
 */

export const PRINTER_TRANSPORTS = ["NETWORK", "USB", "SERIAL"] as const;
export type PrinterTransport = (typeof PRINTER_TRANSPORTS)[number];

export const PRINTER_TRANSPORT_LABELS: Readonly<Record<PrinterTransport, string>> = Object.freeze({
  NETWORK: "网口（TCP 9100）",
  USB: "USB",
  SERIAL: "串口",
});

export const PRINTER_PAPER_WIDTHS = [58, 80] as const;
export type PrinterPaperWidth = (typeof PRINTER_PAPER_WIDTHS)[number];

export const DEFAULT_PRINT_ENCODING = "gb18030";
export const DEFAULT_PRINT_PROFILE = "generic-escpos";

/** 云端打印任务可识别的模板（与后端 templateId 对齐；未知模板回执失败交人工） */
export const PRINT_TEMPLATE_IDS = [
  "receipt-default",
  "kitchen-default",
  "refund-default",
  "shift-default",
] as const;

/** 单条打印机绑定：云端设备编码 ↔ 本机物理连接参数 */
export interface LocalPrinterBinding {
  /** 管理后台「打印设备」里的设备编码（print_printers.code） */
  code: string;
  /** 本机展示名（默认同编码，可改） */
  name: string;
  transport: PrinterTransport;
  /** 网口 IP[:port] / USB vid:pid（空=首台）/ 串口 COM3 */
  address: string;
  paperWidth: PrinterPaperWidth;
  /** retail-print-kit profile id，空按纸宽取通用 ESC/POS */
  profileId: string;
  /** 文本编码，默认 GB18030（中文热敏机实测项） */
  encoding: string;
}
