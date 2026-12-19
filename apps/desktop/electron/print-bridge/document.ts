/**
 * 本机打印文档模型：门店端把云端下发的「模板 + 数据」渲染成行，再翻译为 ESC/POS。
 * 云端只存模板 id 与业务数据（payload），不存 ESC/POS 字节；渲染与指令翻译都在门店端完成，
 * 这样机型差异（纸宽/编码/指令集）只在门店侧处理，云端口径保持统一。
 */

export type PrintAlign = "left" | "center" | "right";

export type PrintLine =
  | { type: "text"; text: string; align?: PrintAlign; bold?: boolean; size?: "normal" | "large" | "double" }
  | { type: "divider"; char?: string }
  | { type: "feed"; lines?: number }
  | { type: "qr"; data: string };

export interface PrintDocument {
  paperWidth: 58 | 80;
  lines: PrintLine[];
  /** 打印完是否走纸切刀（默认切） */
  cut?: boolean;
  /** 结账小票开钱箱（默认不开） */
  openDrawer?: boolean;
}

/** 装机验收测试页：含中文、对齐、分隔线、金额，用于验证 GB18030 编码与切刀 */
export function buildTestDocument(paperWidth: 58 | 80, printerName: string): PrintDocument {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
  return {
    paperWidth,
    lines: [
      { type: "text", text: "餐饮收银台 · 打印测试页", align: "center", bold: true, size: "double" },
      { type: "divider" },
      { type: "text", text: `打印机：${printerName}`, align: "left" },
      { type: "text", text: "中文编码：GB18030", align: "left" },
      { type: "text", text: `打印时间：${stamp}`, align: "left" },
      { type: "text", text: "右对齐金额：¥123.45", align: "right" },
      { type: "divider" },
      { type: "text", text: "打印机链路正常", align: "center", bold: true },
      { type: "feed", lines: 2 },
    ],
    cut: true,
  };
}
