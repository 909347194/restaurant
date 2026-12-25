/**
 * 门店端打印模板：云端只下发 templateId + 业务数据（payload），渲染在门店端完成。
 * 模板字段名容忍多种写法（后端业务事件与手工建单的 payload 形态不完全一致），
 * 缺字段时降级省略而不是抛错；只有未知 templateId 才报错（回执 FAILED_BEFORE_PRINT 交人工）。
 */
import type { PrintDocument, PrintLine } from "./document";

export class TemplateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TemplateError";
  }
}

/** 每行可打印列数：58mm=32 列，80mm=48 列（12×24 西文字体） */
export function columnsFor(paperWidth: 58 | 80): number {
  return paperWidth === 58 ? 32 : 48;
}

/** 展示宽度：CJK/全角字符按 2 列计，其余按 1 列（热敏机等宽点阵的通行口径） */
export function displayWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    width += isWide(code) ? 2 : 1;
  }
  return width;
}

function isWide(code: number): boolean {
  return (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe6f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6)
  );
}

/** 按展示宽度截断，避免长菜名把右列金额挤到下一行 */
export function fitWidth(text: string, maxWidth: number): string {
  if (maxWidth <= 0) return "";
  let out = "";
  let width = 0;
  for (const ch of text) {
    const w = displayWidth(ch);
    if (width + w > maxWidth) break;
    out += ch;
    width += w;
  }
  return out;
}

/** 左右两列对齐到整行（左列超长截断，右列保底完整） */
export function padRow(left: string, right: string, columns: number): string {
  const rightWidth = displayWidth(right);
  const leftMax = Math.max(0, columns - rightWidth - 1);
  const fittedLeft = fitWidth(left, leftMax);
  const gap = Math.max(1, columns - displayWidth(fittedLeft) - rightWidth);
  return `${fittedLeft}${" ".repeat(gap)}${right}`;
}

function str(data: Record<string, unknown>, keys: string[], fallback = ""): string {
  for (const key of keys) {
    const value = data[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return fallback;
}

function num(data: Record<string, unknown>, keys: string[]): number | null {
  for (const key of keys) {
    const value = data[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value.trim() && Number.isFinite(Number(value)))
      return Number(value);
  }
  return null;
}

function money(value: number): string {
  return `¥${value.toFixed(2)}`;
}

function list(data: Record<string, unknown>, keys: string[]): Array<Record<string, unknown>> {
  for (const key of keys) {
    const value = data[key];
    if (Array.isArray(value)) {
      return value.filter(
        (item): item is Record<string, unknown> => Boolean(item) && typeof item === "object",
      );
    }
  }
  return [];
}

function nowText(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function textLine(
  text: string,
  extra: Omit<Extract<PrintLine, { type: "text" }>, "type" | "text"> = {},
): PrintLine {
  return { type: "text", text, ...extra };
}

/** 门店打印内容配置快照（任务入队时由云端写入 payload.printSettings；旧任务无此字段走默认值） */
interface PrintSettingsSnapshot {
  headerNote: string;
  /** 空字符串 = 不打印页脚 */
  receiptFooter: string;
  kitchenFooter: string;
}

const DEFAULT_RECEIPT_FOOTER = "谢谢惠顾，欢迎再次光临";
const DEFAULT_KITCHEN_FOOTER = "请尽快出餐";
const HEADER_NOTE_MAX_LINES = 2;

function readPrintSettings(data: Record<string, unknown>): PrintSettingsSnapshot {
  const raw = data.printSettings;
  const source = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
  if (!source) {
    return {
      headerNote: "",
      receiptFooter: DEFAULT_RECEIPT_FOOTER,
      kitchenFooter: DEFAULT_KITCHEN_FOOTER,
    };
  }
  return {
    headerNote: typeof source.headerNote === "string" ? source.headerNote : "",
    receiptFooter:
      typeof source.receiptFooter === "string"
        ? source.receiptFooter.trim()
        : DEFAULT_RECEIPT_FOOTER,
    kitchenFooter:
      typeof source.kitchenFooter === "string"
        ? source.kitchenFooter.trim()
        : DEFAULT_KITCHEN_FOOTER,
  };
}

/** 抬头附注：按换行拆成最多 2 行、居中小字（地址/电话等），超宽按纸宽截断 */
function headerNoteLines(headerNote: string, columns: number): PrintLine[] {
  return headerNote
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, HEADER_NOTE_MAX_LINES)
    .map((line) => textLine(fitWidth(line, columns), { align: "center" }));
}

function itemLines(
  data: Record<string, unknown>,
  columns: number,
  options: { showPrice: boolean },
): PrintLine[] {
  const items = list(data, ["items", "goods", "dishes", "lines"]);
  if (items.length === 0) return [];
  const lines: PrintLine[] = [{ type: "divider" }];
  for (const item of items) {
    const name = str(item, ["name", "goodsName", "dishName", "title"], "未命名商品");
    const qty = num(item, ["qty", "quantity", "count", "num"]) ?? 1;
    const amount = num(item, ["amount", "totalAmount", "subtotal", "price"]);
    const spec = str(item, ["spec", "specText", "remark", "note"]);
    const left = `x${qty} ${name}${spec ? `（${spec}）` : ""}`;
    if (options.showPrice && amount !== null) {
      lines.push(textLine(padRow(left, money(amount), columns)));
    } else {
      lines.push(textLine(left, { bold: true }));
    }
    const note = str(item, ["remark", "note", "memo"]);
    if (note && !spec.includes(note)) {
      lines.push(textLine(`  备注：${note}`));
    }
  }
  return lines;
}

function renderReceipt(data: Record<string, unknown>, paperWidth: 58 | 80): PrintDocument {
  const columns = columnsFor(paperWidth);
  const storeName = str(data, ["storeName", "shopName", "store"], "餐饮门店");
  const orderNo = str(data, ["orderNo", "bizNo", "orderId"]);
  const table = str(data, ["tableNo", "table", "tableName"]);
  const operator = str(data, ["operatorName", "cashierName", "cashier"]);
  const time = str(data, ["printedAt", "paidAt", "time", "createdAt"], nowText());
  const settings = readPrintSettings(data);

  const lines: PrintLine[] = [
    textLine(storeName, { align: "center", bold: true, size: "large" }),
    ...headerNoteLines(settings.headerNote, columns),
    // 补打票面（收银台补打：isReprint=true）在标题后标注，避免与原始票混淆
    textLine(data.isReprint === true ? "结 账 单（补打）" : "结 账 单", { align: "center", bold: true }),
    { type: "divider" },
  ];
  if (orderNo) lines.push(textLine(padRow("单号", orderNo, columns)));
  if (table) lines.push(textLine(padRow("桌台", table, columns)));
  if (operator) lines.push(textLine(padRow("收银", operator, columns)));
  lines.push(textLine(padRow("时间", time, columns)));
  lines.push(...itemLines(data, columns, { showPrice: true }));
  lines.push({ type: "divider" });

  const total = num(data, ["totalAmount", "amount", "payableAmount", "netAmount"]);
  const discount = num(data, ["discountAmount", "discount"]);
  const received = num(data, ["paidAmount", "receivedAmount", "actualAmount"]);
  const change = num(data, ["changeAmount", "change"]);
  const payMethod = str(data, ["payMethodLabel", "payMethod", "paymentMethod"]);
  const genericKeys = Object.keys(data).filter(
    (key) =>
      ![
        "storeName",
        "shopName",
        "store",
        "orderNo",
        "bizNo",
        "orderId",
        "tableNo",
        "table",
        "tableName",
        "operatorName",
        "cashierName",
        "cashier",
        "printedAt",
        "paidAt",
        "time",
        "createdAt",
        "items",
        "goods",
        "dishes",
        "lines",
        "totalAmount",
        "amount",
        "payableAmount",
        "netAmount",
        "discountAmount",
        "discount",
        "paidAmount",
        "receivedAmount",
        "actualAmount",
        "changeAmount",
        "change",
        "payMethodLabel",
        "payMethod",
        "paymentMethod",
        "remark",
        "openDrawer",
        "isReprint",
      ].includes(key),
  );

  if (total !== null)
    lines.push(textLine(padRow("合计", money(total), columns), { bold: true, size: "large" }));
  if (discount !== null && discount > 0)
    lines.push(textLine(padRow("优惠", `-${money(discount)}`, columns)));
  if (payMethod) lines.push(textLine(padRow("支付方式", payMethod, columns)));
  if (received !== null) lines.push(textLine(padRow("实收", money(received), columns)));
  if (change !== null && change > 0) lines.push(textLine(padRow("找零", money(change), columns)));
  if (total === null && genericKeys.length > 0) {
    for (const key of genericKeys.slice(0, 8)) {
      const value = data[key];
      if (typeof value === "string" || typeof value === "number") {
        lines.push(textLine(padRow(key, String(value), columns)));
      }
    }
  }
  const remark = str(data, ["remark"]);
  if (remark) lines.push(textLine(`备注：${remark}`));
  lines.push({ type: "divider" });
  if (settings.receiptFooter) lines.push(textLine(settings.receiptFooter, { align: "center" }));
  lines.push({ type: "feed", lines: 2 });

  return {
    paperWidth,
    lines,
    cut: true,
    openDrawer: data.openDrawer === true,
  };
}

function renderKitchen(data: Record<string, unknown>, paperWidth: 58 | 80): PrintDocument {
  const columns = columnsFor(paperWidth);
  const table = str(data, ["tableNo", "table", "tableName"], "外带");
  const orderNo = str(data, ["orderNo", "bizNo"]);
  const time = str(data, ["printedAt", "createdAt", "time"], nowText());
  const guests = num(data, ["guestCount", "peopleCount", "guests"]);
  const settings = readPrintSettings(data);
  const lines: PrintLine[] = [
    textLine(data.isReprint === true ? "后 厨 单（补打）" : "后 厨 单", { align: "center", bold: true, size: "double" }),
    { type: "divider" },
    textLine(padRow("桌台", table, columns), { bold: true, size: "large" }),
  ];
  if (orderNo) lines.push(textLine(padRow("单号", orderNo, columns)));
  if (guests !== null) lines.push(textLine(padRow("人数", `${guests} 人`, columns)));
  lines.push(textLine(padRow("时间", time, columns)));
  lines.push(...itemLines(data, columns, { showPrice: false }));
  lines.push({ type: "divider" });
  const remark = str(data, ["remark", "orderRemark"]);
  if (remark) lines.push(textLine(`整单备注：${remark}`, { bold: true }));
  if (settings.kitchenFooter)
    lines.push(textLine(settings.kitchenFooter, { align: "center", bold: true }));
  lines.push({ type: "feed", lines: 2 });
  return { paperWidth, lines, cut: true };
}

function renderAdd(data: Record<string, unknown>, paperWidth: 58 | 80): PrintDocument {
  const columns = columnsFor(paperWidth);
  const table = str(data, ["tableNo", "table", "tableName"], "外带");
  const orderNo = str(data, ["orderNo", "bizNo"]);
  const time = str(data, ["printedAt", "createdAt", "time"], nowText());
  const guests = num(data, ["guestCount", "peopleCount", "guests"]);
  const settings = readPrintSettings(data);
  const lines: PrintLine[] = [
    textLine("加 菜 单", { align: "center", bold: true, size: "double" }),
    { type: "divider" },
    textLine(padRow("桌台", table, columns), { bold: true, size: "large" }),
  ];
  if (orderNo) lines.push(textLine(padRow("单号", orderNo, columns)));
  if (guests !== null) lines.push(textLine(padRow("人数", `${guests} 人`, columns)));
  lines.push(textLine(padRow("时间", time, columns)));
  lines.push(...itemLines(data, columns, { showPrice: false }));
  lines.push({ type: "divider" });
  const remark = str(data, ["remark", "orderRemark"]);
  if (remark) lines.push(textLine(`整单备注：${remark}`, { bold: true }));
  if (settings.kitchenFooter)
    lines.push(textLine(settings.kitchenFooter, { align: "center", bold: true }));
  lines.push({ type: "feed", lines: 2 });
  return { paperWidth, lines, cut: true };
}

function renderVoid(data: Record<string, unknown>, paperWidth: 58 | 80): PrintDocument {
  const columns = columnsFor(paperWidth);
  const table = str(data, ["tableNo", "table", "tableName"], "外带");
  const orderNo = str(data, ["orderNo", "bizNo"]);
  const operator = str(data, ["operatorName", "cashierName", "operator"]);
  const time = str(data, ["printedAt", "voidedAt", "time"], nowText());
  const reason = str(data, ["reason", "voidReason"], "未填写");
  const allVoided = data.allVoided === true;
  const lines: PrintLine[] = [
    textLine("退 菜 单", { align: "center", bold: true, size: "double" }),
    { type: "divider" },
    textLine(padRow("桌台", table, columns), { bold: true, size: "large" }),
  ];
  if (orderNo) lines.push(textLine(padRow("单号", orderNo, columns)));
  if (operator) lines.push(textLine(padRow("操作人", operator, columns)));
  lines.push(textLine(padRow("时间", time, columns)));
  lines.push(...itemLines(data, columns, { showPrice: false }));
  lines.push({ type: "divider" });
  lines.push(textLine(`退菜原因：${reason}`, { bold: true }));
  if (allVoided) lines.push(textLine("本单已全部退菜，请整单撤下", { bold: true }));
  lines.push(textLine("请后厨确认退菜并及时处理", { align: "center" }));
  lines.push({ type: "feed", lines: 2 });
  return { paperWidth, lines, cut: true };
}

function renderTable(data: Record<string, unknown>, paperWidth: 58 | 80): PrintDocument {
  const columns = columnsFor(paperWidth);
  const table = str(data, ["tableNo", "table", "tableName"], "外带");
  const orderNo = str(data, ["orderNo", "bizNo"]);
  const time = str(data, ["printedAt", "createdAt", "time"], nowText());
  const guests = num(data, ["guestCount", "peopleCount", "guests"]);
  const settings = readPrintSettings(data);
  const lines: PrintLine[] = [
    textLine("压 桌 单", { align: "center", bold: true, size: "double" }),
    { type: "divider" },
    textLine(padRow("桌台", table, columns), { bold: true, size: "large" }),
  ];
  if (orderNo) lines.push(textLine(padRow("单号", orderNo, columns)));
  if (guests !== null) lines.push(textLine(padRow("人数", `${guests} 人`, columns)));
  lines.push(textLine(padRow("时间", time, columns)));
  lines.push(...itemLines(data, columns, { showPrice: false }));
  lines.push({ type: "divider" });
  const remark = str(data, ["remark", "orderRemark"]);
  if (remark) lines.push(textLine(`整单备注：${remark}`, { bold: true }));
  lines.push(textLine("请核对菜品，如需加菜请联系服务员", { align: "center" }));
  if (settings.receiptFooter) lines.push(textLine(settings.receiptFooter, { align: "center" }));
  lines.push({ type: "feed", lines: 2 });
  return { paperWidth, lines, cut: true };
}

function renderPrecheck(data: Record<string, unknown>, paperWidth: 58 | 80): PrintDocument {
  const columns = columnsFor(paperWidth);
  const storeName = str(data, ["storeName", "shopName", "store"], "餐饮门店");
  const orderNo = str(data, ["orderNo", "bizNo"]);
  const table = str(data, ["tableNo", "table", "tableName"]);
  const operator = str(data, ["operatorName", "cashierName"]);
  const time = str(data, ["printedAt", "createdAt", "time"], nowText());
  const settings = readPrintSettings(data);
  const lines: PrintLine[] = [
    textLine(storeName, { align: "center", bold: true, size: "large" }),
    ...headerNoteLines(settings.headerNote, columns),
    textLine("预 结 单", { align: "center", bold: true }),
    { type: "divider" },
  ];
  if (orderNo) lines.push(textLine(padRow("单号", orderNo, columns)));
  if (table) lines.push(textLine(padRow("桌台", table, columns)));
  if (operator) lines.push(textLine(padRow("收银", operator, columns)));
  lines.push(textLine(padRow("时间", time, columns)));
  lines.push(...itemLines(data, columns, { showPrice: true }));
  lines.push({ type: "divider" });
  const total = num(data, ["totalAmount", "amount", "payableAmount"]);
  if (total !== null)
    lines.push(textLine(padRow("应收合计", money(total), columns), { bold: true, size: "large" }));
  const remark = str(data, ["remark"]);
  if (remark) lines.push(textLine(`备注：${remark}`));
  lines.push({ type: "divider" });
  lines.push(textLine("本单为预结单，非付款凭证", { align: "center" }));
  lines.push(textLine("请至收银台结账", { align: "center", bold: true }));
  if (settings.receiptFooter) lines.push(textLine(settings.receiptFooter, { align: "center" }));
  lines.push({ type: "feed", lines: 2 });
  return { paperWidth, lines, cut: true };
}

function renderRefund(data: Record<string, unknown>, paperWidth: 58 | 80): PrintDocument {
  const columns = columnsFor(paperWidth);
  const storeName = str(data, ["storeName", "shopName", "store"], "餐饮门店");
  const amount = num(data, ["refundAmount", "amount", "totalAmount"]);
  const settings = readPrintSettings(data);
  const lines: PrintLine[] = [
    textLine(storeName, { align: "center", bold: true, size: "large" }),
    ...headerNoteLines(settings.headerNote, columns),
    textLine("退 款 单", { align: "center", bold: true }),
    { type: "divider" },
  ];
  const orderNo = str(data, ["orderNo", "bizNo"]);
  const originNo = str(data, ["originOrderNo", "sourceOrderNo"]);
  const table = str(data, ["tableNo", "table", "tableName"]);
  const reason = str(data, ["reason", "refundReason"]);
  const operator = str(data, ["operatorName", "cashierName"]);
  const time = str(data, ["printedAt", "refundedAt", "time"], nowText());
  if (orderNo) lines.push(textLine(padRow("单号", orderNo, columns)));
  if (originNo) lines.push(textLine(padRow("原单号", originNo, columns)));
  if (table) lines.push(textLine(padRow("桌台", table, columns)));
  if (amount !== null)
    lines.push(textLine(padRow("退款金额", money(amount), columns), { bold: true, size: "large" }));
  if (reason) lines.push(textLine(padRow("原因", reason, columns)));
  if (operator) lines.push(textLine(padRow("操作人", operator, columns)));
  lines.push(textLine(padRow("时间", time, columns)));
  lines.push({ type: "divider" });
  lines.push(textLine("请顾客签字确认", { align: "center" }));
  lines.push({ type: "feed", lines: 2 });
  return { paperWidth, lines, cut: true };
}

function renderShift(data: Record<string, unknown>, paperWidth: 58 | 80): PrintDocument {
  const columns = columnsFor(paperWidth);
  const storeName = str(data, ["storeName", "shopName", "store"], "餐饮门店");
  const cashier = str(data, ["cashierName", "operatorName", "cashier"]);
  const startedAt = str(data, ["startedAt", "startTime"]);
  const endedAt = str(data, ["endedAt", "endTime"]);

  const settings = readPrintSettings(data);
  const lines: PrintLine[] = [
    textLine(storeName, { align: "center", bold: true, size: "large" }),
    ...headerNoteLines(settings.headerNote, columns),
    textLine("交 班 单", { align: "center", bold: true }),
    { type: "divider" },
  ];
  if (cashier) lines.push(textLine(padRow("收银", cashier, columns)));
  if (startedAt) lines.push(textLine(padRow("开始", startedAt, columns)));
  if (endedAt) lines.push(textLine(padRow("结束", endedAt, columns)));

  // 渠道汇总：后端按固定顺序零值补齐并带中文渠道名，门店端只负责排版
  const channels = list(data, ["channels", "channelSummary"]);
  if (channels.length > 0) {
    lines.push({ type: "divider" });
    lines.push(textLine("渠道汇总", { bold: true }));
    for (const channel of channels) {
      const name = str(channel, ["name", "label", "channel"], "未知渠道");
      const count = num(channel, ["count", "qty"]) ?? 0;
      const amount = num(channel, ["amount", "total"]) ?? 0;
      lines.push(textLine(padRow(`${name}（${count}笔）`, money(amount), columns)));
    }
  }

  lines.push({ type: "divider" });
  const expected = num(data, ["cashExpected"]);
  const float = num(data, ["cashFloat"]);
  const counted = num(data, ["cashCounted"]);
  const diff = num(data, ["cashDiff"]);
  if (expected !== null) lines.push(textLine(padRow("应收现金", money(expected), columns)));
  if (float !== null) lines.push(textLine(padRow("备用金", money(float), columns)));
  if (counted !== null)
    lines.push(textLine(padRow("实收现金", money(counted), columns), { bold: true }));
  if (diff !== null) {
    const diffText =
      diff > 0 ? `长款 +${money(diff)}` : diff < 0 ? `短款 -${money(Math.abs(diff))}` : "平账";
    lines.push(textLine(padRow("长短款", diffText, columns), { bold: true, size: "large" }));
  }
  const remark = str(data, ["remark"]);
  if (remark) lines.push(textLine(`备注：${remark}`));

  lines.push({ type: "divider" });
  lines.push(textLine("请收银员与店长双方签字确认", { align: "center" }));
  lines.push({ type: "feed", lines: 2 });
  return { paperWidth, lines, cut: true };
}

const TEMPLATES: Readonly<
  Record<string, (data: Record<string, unknown>, paperWidth: 58 | 80) => PrintDocument>
> = Object.freeze({
  "receipt-default": renderReceipt,
  "kitchen-default": renderKitchen,
  "add-default": renderAdd,
  "void-default": renderVoid,
  "precheck-default": renderPrecheck,
  "table-default": renderTable,
  "refund-default": renderRefund,
  "shift-default": renderShift,
});

export function isKnownTemplate(templateId: string): boolean {
  return Object.prototype.hasOwnProperty.call(TEMPLATES, templateId);
}

/** 渲染模板：未知模板抛 TemplateError（调用方回执 FAILED_BEFORE_PRINT，交人工处理） */
export function renderTemplate(
  templateId: string,
  data: Record<string, unknown>,
  paperWidth: 58 | 80,
): PrintDocument {
  const renderer = TEMPLATES[templateId];
  if (!renderer) throw new TemplateError(`未知打印模板：${templateId}`);
  return renderer(data, paperWidth);
}
