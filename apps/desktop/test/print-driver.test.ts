import { describe, expect, it } from "vitest";
import { Printer, genericEscPos, type PrinterStatus } from "retail-print-kit";
import type { PrintDocument } from "../electron/print-bridge/document";
import { buildTestDocument } from "../electron/print-bridge/document";
import {
  applyPrintDocument,
  createDriver,
  mapPrinterStatus,
  type PayloadBuilder,
} from "../electron/print-bridge/drivers/retail-print-kit.driver";
import {
  isAddressValid,
  parseNetworkAddress,
  parseUsbAddress,
  resolveProfile,
} from "../electron/print-bridge/drivers/profile";
import { PrintDriverError, toDriverError } from "../electron/print-bridge/types";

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

  it("打印文档经真实编码器输出 GB18030 中文", () => {
    const profile = resolveProfile({ paperWidth: 80 });
    const printer = new Printer(
      { name: "fake", open: async () => undefined, write: async () => undefined, close: async () => undefined },
      profile,
    );
    const document: PrintDocument = {
      paperWidth: 80,
      lines: [
        { type: "text", text: "测试中文", align: "center", bold: true, size: "double" },
        { type: "divider" },
        { type: "text", text: "合计 88.00", align: "right" },
      ],
      cut: true,
    };
    applyPrintDocument(printer, document);
    const buffer = printer.toBuffer();
    const decoded = new TextDecoder("gb18030").decode(buffer);
    expect(decoded).toContain("测试中文");
    expect(decoded).toContain("合计 88.00");
    // 末尾包含切刀指令 GS V
    expect(buffer.includes(Buffer.from([0x1d, 0x56]))).toBe(true);
  });
});

describe("打印文档指令映射", () => {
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
    applyPrintDocument(builder, {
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

  it("开钱箱与不切纸由文档控制", () => {
    const { calls, builder } = recorder();
    applyPrintDocument(builder, {
      paperWidth: 80,
      lines: [{ type: "divider", char: "=" }],
      cut: false,
      openDrawer: true,
    });
    expect(calls).toEqual(["divider:=", "drawer:2"]);
  });

  it("二维码居中输出", () => {
    const { calls, builder } = recorder();
    applyPrintDocument(builder, {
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

  it("缺纸/开盖/离线映射为统一状态", () => {
    const paperOut = mapPrinterStatus({ ...baseStatus, paperOut: true });
    expect(paperOut.online).toBe(true);
    expect(paperOut.paperOut).toBe(true);
    expect(paperOut.error).toBe("打印机缺纸");

    const cover = mapPrinterStatus({ ...baseStatus, coverOpen: true });
    expect(cover.coverOpen).toBe(true);
    expect(cover.error).toBe("打印机开盖");

    const offline = mapPrinterStatus({ ...baseStatus, online: false });
    expect(offline.online).toBe(false);

    const unsupported = mapPrinterStatus({ ...baseStatus, supported: false });
    expect(unsupported.supportedStatus).toBe(false);
    expect(unsupported.online).toBe(true);
  });

  it("底层异常按错误码分类并保留失败阶段", () => {
    expect(toDriverError(new Error("connect ECONNREFUSED 192.168.1.50:9100")).code).toBe("OFFLINE");
    expect(toDriverError(new Error("write ETIMEDOUT")).code).toBe("TIMEOUT");
    expect(toDriverError(new Error("write ETIMEDOUT"), "after-send").stage).toBe("after-send");
    expect(toDriverError(new PrintDriverError("INVALID_PAYLOAD", "bad")).code).toBe("INVALID_PAYLOAD");
    // 未识别异常默认按 before-send（可重试），由调用方显式区分 after-send
    expect(toDriverError(new Error("boom")).stage).toBe("before-send");
  });

  it("未配置地址的驱动直接报 NOT_CONFIGURED（发出前失败）", async () => {
    const driver = createDriver({ transport: "NETWORK", address: "", paperWidth: 80 });
    await expect(
      driver.print({ paperWidth: 80, lines: [{ type: "text", text: "x" }] }),
    ).rejects.toMatchObject({ code: "NOT_CONFIGURED", stage: "before-send" });
    const status = await driver.status();
    expect(status.online).toBe(false);
    expect(status.error).toContain("未配置打印机地址");
  });
});

describe("测试打印文档", () => {
  it("含中文、纸宽与切纸", () => {
    const document = buildTestDocument(58, "前台小票机");
    expect(document.paperWidth).toBe(58);
    expect(document.cut).toBe(true);
    expect(
      document.lines.some((line) => line.type === "text" && line.text.includes("打印测试页")),
    ).toBe(true);
    expect(
      document.lines.some((line) => line.type === "text" && line.text.includes("前台小票机")),
    ).toBe(true);
  });
});
