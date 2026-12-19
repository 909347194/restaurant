import { describe, expect, it } from "vitest";
import { Printer, genericEscPos, type PrinterStatus } from "retail-print-kit";
import type { PrintPayload } from "@restaurant/shared";
import {
  applyPrintPayload,
  mapPrinterStatus,
  type PayloadBuilder,
} from "../electron/print-bridge/drivers/retail-print-kit.driver";
import {
  isAddressValid,
  parseNetworkAddress,
  parseUsbAddress,
  resolveProfile,
} from "../electron/print-bridge/drivers/profile";
import { deriveDeviceStatus, INITIAL_PRINTER_STATUS } from "../electron/print-bridge/device-status";
import { PrintDriverError, toDriverError } from "../electron/print-bridge/types";
import { buildTestPayload } from "../electron/print-bridge/index";

describe("打印地址解析", () => {
  it("网口地址支持默认端口 9100", () => {
    expect(parseNetworkAddress("192.168.1.50")).toEqual({ host: "192.168.1.50", port: 9100 });
    expect(parseNetworkAddress("192.168.1.50:9101")).toEqual({ host: "192.168.1.50", port: 9101 });
    expect(parseNetworkAddress("")).toBeNull();
    expect(parseNetworkAddress("bad host!")).toBeNull();
  });

  it("USB 地址解析 vid:pid", () => {
    expect(parseUsbAddress("04b8:0202")).toEqual({ vendorId: 0x04b8, productId: 0x0202 });
    expect(parseUsbAddress("0x04b8:0x0202")).toEqual({ vendorId: 0x04b8, productId: 0x0202 });
    expect(parseUsbAddress("04b8")).toEqual({ vendorId: 0x04b8 });
    expect(parseUsbAddress("")).toEqual({});
  });

  it("地址校验：USB 可自动选首台，网口/串口必填", () => {
    expect(isAddressValid("USB", "")).toBe(true);
    expect(isAddressValid("NETWORK", "")).toBe(false);
    expect(isAddressValid("NETWORK", "10.0.0.8")).toBe(true);
    expect(isAddressValid("SERIAL", "COM3")).toBe(true);
    expect(isAddressValid("SERIAL", "")).toBe(false);
  });
});

describe("profile 解析与 GB18030 编码", () => {
  it("默认覆盖为 GB18030 且清空代码页", () => {
    const profile = resolveProfile({ profileId: "generic-escpos", paperWidth: 80 });
    expect(profile.encoding).toBe("gb18030");
    expect(profile.codepage).toBeNull();
  });

  it("58mm 纸宽回退到 58mm profile", () => {
    const profile = resolveProfile({ profileId: "generic-escpos", paperWidth: 58 });
    expect(profile.paper).toBe(58);
    expect(profile.columns.a).toBe(32);
  });

  it("未知 profile 回退通用 ESC/POS", () => {
    const profile = resolveProfile({ profileId: "not-exist", paperWidth: 80 });
    expect(profile.id).toBe(genericEscPos.id);
  });

  it("打印载荷经真实编码器输出 GB18030 中文", () => {
    const profile = resolveProfile({ paperWidth: 80 });
    const printer = new Printer(
      { name: "fake", open: async () => undefined, write: async () => undefined, close: async () => undefined },
      profile,
    );
    const payload: PrintPayload = {
      paperWidth: 80,
      lines: [
        { type: "text", text: "测试中文", align: "center", bold: true, size: "double" },
        { type: "divider" },
        { type: "text", text: "合计 88.00", align: "right" },
      ],
      cut: true,
    };
    applyPrintPayload(printer, payload);
    const buffer = printer.toBuffer();
    const decoded = new TextDecoder("gb18030").decode(buffer);
    expect(decoded).toContain("测试中文");
    expect(decoded).toContain("合计 88.00");
    // 末尾包含切刀指令 GS V
    expect(buffer.includes(Buffer.from([0x1d, 0x56]))).toBe(true);
  });
});

describe("打印载荷指令映射", () => {
  function recorder() {
    const calls: string[] = [];
    const builder: PayloadBuilder = {
      align: (a) => calls.push(`align:${a}`),
      style: (s) => calls.push(`style:${s}`),
      size: (w, h) => calls.push(`size:${w}x${h}`),
      print: (t) => calls.push(`print:${t}`),
      newLine: () => calls.push("newline"),
      feed: (n) => calls.push(`feed:${n ?? 1}`),
      drawLine: (c) => calls.push(`divider:${c ?? "-"}`),
      qr: (d) => calls.push(`qr:${d}`),
      cashdraw: (p) => calls.push(`drawer:${p}`),
      cut: () => calls.push("cut"),
    };
    return { calls, builder };
  }

  it("文本行设置样式后复位，末尾切纸", () => {
    const { calls, builder } = recorder();
    applyPrintPayload(builder, {
      paperWidth: 80,
      lines: [{ type: "text", text: "桌号 A1", align: "center", bold: true, size: "large" }],
    });
    expect(calls).toEqual([
      "align:center",
      "style:b",
      "size:2x1",
      "print:桌号 A1",
      "newline",
      "size:1x1",
      "style:normal",
      "align:left",
      "feed:3",
      "cut",
    ]);
  });

  it("开钱箱与不切纸由 payload 控制", () => {
    const { calls, builder } = recorder();
    applyPrintPayload(builder, {
      paperWidth: 80,
      lines: [{ type: "divider", char: "=" }],
      cut: false,
      openDrawer: true,
    });
    expect(calls).toEqual(["divider:=", "drawer:2"]);
  });

  it("二维码居中输出", () => {
    const { calls, builder } = recorder();
    applyPrintPayload(builder, {
      paperWidth: 80,
      lines: [{ type: "qr", data: "https://example.com" }],
      cut: false,
    });
    expect(calls).toEqual(["align:center", "qr:https://example.com", "newline", "align:left"]);
  });
});

describe("硬件状态与错误分类", () => {
  const baseStatus: PrinterStatus = {
    supported: true,
    online: true,
    coverOpen: false,
    paperOut: false,
    paperNearEnd: false,
    cutterError: false,
    recoverableError: false,
    unrecoverableError: false,
    drawerPinHigh: false,
    raw: [],
  };

  it("缺纸优先映射为 NO_PAPER", () => {
    const status = mapPrinterStatus({ ...baseStatus, paperOut: true });
    expect(status.online).toBe(true);
    expect(status.paperOut).toBe(true);
    expect(deriveDeviceStatus(status)).toBe("NO_PAPER");
  });

  it("开盖映射为 ERROR，离线映射为 OFFLINE", () => {
    expect(deriveDeviceStatus(mapPrinterStatus({ ...baseStatus, coverOpen: true }))).toBe("ERROR");
    expect(deriveDeviceStatus(mapPrinterStatus({ ...baseStatus, online: false }))).toBe("OFFLINE");
    expect(deriveDeviceStatus(mapPrinterStatus(baseStatus))).toBe("ONLINE");
    expect(deriveDeviceStatus(INITIAL_PRINTER_STATUS)).toBe("OFFLINE");
  });

  it("底层异常按可恢复性分类", () => {
    expect(toDriverError(new Error("connect ECONNREFUSED 192.168.1.50:9100")).code).toBe("OFFLINE");
    expect(toDriverError(new Error("write ETIMEDOUT")).recoverable).toBe(true);
    expect(toDriverError(new PrintDriverError("INVALID_PAYLOAD", "bad")).recoverable).toBe(false);
  });
});

describe("测试打印载荷", () => {
  it("含中文与纸宽，末尾不切纸由调用方决定（默认切纸）", () => {
    const payload = buildTestPayload(58);
    expect(payload.paperWidth).toBe(58);
    expect(payload.cut).toBe(true);
    expect(payload.lines.some((line) => line.type === "text" && line.text.includes("打印测试页"))).toBe(true);
  });
});
