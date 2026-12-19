/**
 * retail-print-kit 驱动实现（隔离在 PrintDriver 接口之后）。
 * 支持网口（TCP 9100）/ USB（需可选依赖 usb）/ 串口（需可选依赖 serialport），
 * 静默出纸：ESC/POS 指令直发，不经过系统打印对话框。
 */
import {
  NetTransport,
  Printer,
  type PrinterStatus,
  type Transport,
} from "retail-print-kit";
import { SerialTransport } from "retail-print-kit/serial";
import { UsbTransport } from "retail-print-kit/usb";
import type { PrinterTransport } from "@ipc/print-options";
import type { PrintDocument } from "../document";
import {
  PrintDriverError,
  toDriverError,
  type DriverStatus,
  type PrintDriver,
} from "../types";
import { isAddressValid, parseNetworkAddress, parseUsbAddress, resolveProfile } from "./profile";

/** 驱动需要的打印机配置（来自本机打印机绑定） */
export interface RetailDriverOptions {
  transport: PrinterTransport;
  address: string;
  paperWidth: 58 | 80;
  profileId?: string;
  encoding?: string;
  statusTimeoutMs?: number;
}

/** 可记录指令的 builder 最小接口（OpBuilder 满足），便于单测直接验证 ops */
export interface PayloadBuilder {
  align(align: "left" | "center" | "right"): unknown;
  style(style: "normal" | "b"): unknown;
  size(width: number, height: number): unknown;
  print(content: string): unknown;
  newLine(count?: number): unknown;
  feed(lines?: number): unknown;
  drawLine(char?: string): unknown;
  qr(data: string): unknown;
  cashdraw(pin?: 2 | 5): unknown;
  cut(partial?: boolean, feed?: number): unknown;
}

/**
 * 把门店端渲染好的打印行翻译成 ESC/POS 指令。
 * 每行独立设置样式并在行尾复位，避免样式泄漏到下一行。
 */
export function applyPrintDocument(builder: PayloadBuilder, document: PrintDocument): void {
  for (const line of document.lines) {
    switch (line.type) {
      case "text": {
        builder.align(line.align ?? "left");
        if (line.bold) builder.style("b");
        if (line.size === "large") builder.size(2, 1);
        if (line.size === "double") builder.size(2, 2);
        builder.print(line.text);
        builder.newLine();
        builder.size(1, 1);
        builder.style("normal");
        builder.align("left");
        break;
      }
      case "divider":
        builder.drawLine(line.char ?? "-");
        break;
      case "feed":
        builder.feed(line.lines ?? 1);
        break;
      case "qr":
        builder.align("center");
        builder.qr(line.data);
        builder.newLine();
        builder.align("left");
        break;
    }
  }
  if (document.openDrawer) builder.cashdraw(2);
  if (document.cut !== false) {
    builder.feed(3);
    builder.cut(false, 0);
  }
}

/** 把 ESC/POS 状态字映射为统一驱动状态 */
export function mapPrinterStatus(status: PrinterStatus, now = Date.now()): DriverStatus {
  if (!status.supported) {
    return {
      online: true,
      paperOut: false,
      coverOpen: false,
      error: null,
      supportedStatus: false,
      checkedAt: now,
    };
  }
  const coverOpen = Boolean(status.coverOpen);
  const paperOut = Boolean(status.paperOut);
  const error = paperOut
    ? "打印机缺纸"
    : coverOpen
      ? "打印机开盖"
      : status.cutterError
        ? "切刀异常"
        : status.unrecoverableError
          ? "打印机不可恢复错误"
          : status.recoverableError
            ? "打印机可恢复错误（过热/电压）"
            : null;
  const online = Boolean(status.online) && !status.unrecoverableError;
  return {
    online,
    paperOut,
    coverOpen,
    error,
    supportedStatus: true,
    checkedAt: now,
  };
}

export class RetailPrintKitDriver implements PrintDriver {
  readonly name = "retail-print-kit";
  private readonly options: RetailDriverOptions;

  constructor(options: RetailDriverOptions) {
    this.options = options;
  }

  private createTransport(): Transport {
    const { transport, address } = this.options;
    if (!isAddressValid(transport, address)) {
      throw new PrintDriverError("NOT_CONFIGURED", "未配置打印机地址");
    }
    if (transport === "NETWORK") {
      const parsed = parseNetworkAddress(address);
      if (!parsed) throw new PrintDriverError("NOT_CONFIGURED", `网口地址不合法：${address}`);
      return new NetTransport(parsed.host, { port: parsed.port, timeout: 5000 });
    }
    if (transport === "USB") {
      const usbOptions = parseUsbAddress(address);
      return new UsbTransport({
        ...usbOptions,
        timeout: 5000,
      });
    }
    return new SerialTransport(address.trim(), { baudRate: 9600, timeout: 5000 });
  }

  private createPrinter(paperWidth: 58 | 80): Printer {
    const profile = resolveProfile({
      profileId: this.options.profileId,
      paperWidth,
      encoding: this.options.encoding,
    });
    return new Printer(this.createTransport(), profile, {
      initOnOpen: true,
      statusTimeout: this.options.statusTimeoutMs ?? 2000,
    });
  }

  /**
   * 分阶段区分失败语义：
   * - open() 失败（连不上/缺纸/开盖）→ before-send，数据未写出，云端可安全重试；
   * - open() 之后 flush/close 失败（超时/断链）→ after-send，字节可能已到打印机，
   *   只能报「结果未知」，绝不自动重试。
   */
  async print(document: PrintDocument): Promise<void> {
    const printer = this.createPrinter(document.paperWidth);
    try {
      await printer.open();
    } catch (err) {
      throw toDriverError(err, "before-send");
    }
    try {
      applyPrintDocument(printer, document);
      await printer.close();
    } catch (err) {
      await printer.close().catch(() => undefined);
      throw toDriverError(err, "after-send");
    }
  }

  async status(): Promise<DriverStatus> {
    let printer: Printer;
    try {
      printer = this.createPrinter(this.options.paperWidth);
      await printer.open();
    } catch (err) {
      const mapped = toDriverError(err, "before-send");
      return {
        online: false,
        paperOut: mapped.code === "PAPER_OUT",
        coverOpen: mapped.code === "COVER_OPEN",
        error: mapped.message,
        supportedStatus: false,
        checkedAt: Date.now(),
      };
    }
    try {
      const status = await printer.status();
      return mapPrinterStatus(status);
    } catch (err) {
      const mapped = toDriverError(err, "before-send");
      return {
        online: false,
        paperOut: mapped.code === "PAPER_OUT",
        coverOpen: mapped.code === "COVER_OPEN",
        error: mapped.message,
        supportedStatus: false,
        checkedAt: Date.now(),
      };
    } finally {
      await printer.close().catch(() => undefined);
    }
  }
}

export function createDriver(options: RetailDriverOptions): PrintDriver {
  return new RetailPrintKitDriver(options);
}
