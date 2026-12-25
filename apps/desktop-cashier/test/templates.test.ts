import { describe, expect, it } from "vitest";
import {
  renderTemplate,
  isKnownTemplate,
  TemplateError,
  columnsFor,
  displayWidth,
  fitWidth,
  padRow,
} from "../electron/print-bridge/templates";

describe("列宽与对齐", () => {
  it("58mm=32 列，80mm=48 列", () => {
    expect(columnsFor(58)).toBe(32);
    expect(columnsFor(80)).toBe(48);
  });

  it("中文按 2 列计宽", () => {
    expect(displayWidth("后厨单")).toBe(6);
    expect(displayWidth("A1")).toBe(2);
    expect(displayWidth("¥88.00")).toBe(6);
  });

  it("超长左列按展示宽度截断，右列完整保留", () => {
    expect(fitWidth("红烧牛肉面加蛋加面", 8)).toBe("红烧牛肉");
    const row = padRow("红烧牛肉面加蛋加面", "¥88.00", 32);
    expect(displayWidth(row)).toBeLessThanOrEqual(32);
    expect(row.endsWith("¥88.00")).toBe(true);
  });

  it("左右列对齐到整行", () => {
    const row = padRow("合计", "¥12.00", 32);
    expect(displayWidth(row)).toBe(32);
    expect(row.startsWith("合计")).toBe(true);
    expect(row.endsWith("¥12.00")).toBe(true);
  });
});

describe("模板渲染", () => {
  it("结账单：门店/桌台/明细/合计/实收/找零", () => {
    const doc = renderTemplate(
      "receipt-default",
      {
        storeName: "望京店",
        orderNo: "SO-001",
        tableNo: "A08",
        operatorName: "张三",
        items: [
          { name: "宫保鸡丁", qty: 2, amount: 76 },
          { name: "米饭", qty: 2, amount: 6, remark: "不要香菜" },
        ],
        totalAmount: 82,
        discountAmount: 2,
        paidAmount: 100,
        changeAmount: 18,
        payMethodLabel: "现金",
        openDrawer: true,
      },
      80,
    );
    const text = doc.lines
      .map((line) => (line.type === "text" ? line.text : `[${line.type}]`))
      .join("\n");
    expect(doc.paperWidth).toBe(80);
    expect(doc.cut).toBe(true);
    expect(doc.openDrawer).toBe(true);
    expect(text).toContain("望京店");
    expect(text).toContain("结 账 单");
    expect(text).toContain("x2 宫保鸡丁");
    expect(text).toContain("¥76.00");
    expect(text).toContain("x2 米饭（不要香菜）");
    expect(text).toContain("合计");
    expect(text).toContain("¥82.00");
    expect(text).toContain("现金");
    expect(text).toContain("找零");
    expect(text).toContain("¥18.00");
  });

  it("结账单缺字段时降级：仅金额也能打印，不抛错", () => {
    const doc = renderTemplate("receipt-default", { amount: 88, table: "A08" }, 58);
    const text = doc.lines.map((line) => (line.type === "text" ? line.text : "")).join("\n");
    expect(doc.paperWidth).toBe(58);
    expect(doc.openDrawer).toBe(false);
    expect(text).toContain("¥88.00");
    expect(text).toContain("A08");
  });

  it("后厨单：桌台加粗、菜品不显示金额、带整单备注", () => {
    const doc = renderTemplate(
      "kitchen-default",
      {
        tableNo: "B12",
        orderNo: "SO-002",
        guestCount: 4,
        items: [{ name: "水煮鱼", qty: 1, spec: "微辣" }],
        remark: "先上凉菜",
      },
      80,
    );
    const text = doc.lines
      .map((line) => (line.type === "text" ? line.text : `[${line.type}]`))
      .join("\n");
    expect(text).toContain("后 厨 单");
    expect(text).toContain("B12");
    expect(text).toContain("x1 水煮鱼（微辣）");
    expect(text).toContain("整单备注：先上凉菜");
    expect(text).not.toContain("¥");
  });

  it("补打票面：isReprint=true 时结账单/后厨单标题标注「补打」，且不开钱箱", () => {
    const receipt = renderTemplate(
      "receipt-default",
      {
        storeName: "望京店",
        orderNo: "SO-009",
        paidAt: "2026-12-25 12:00",
        items: [{ name: "牛肉面", qty: 1, amount: 28 }],
        totalAmount: 28,
        paidAmount: 28,
        payMethodLabel: "现金",
        // 服务端补打会把 openDrawer 强制为 false；即使模板收到 true 也由 isReprint 之外的口径决定
        openDrawer: false,
        isReprint: true,
      },
      80,
    );
    const receiptText = receipt.lines.map((l) => (l.type === "text" ? l.text : "")).join("\n");
    expect(receiptText).toContain("结 账 单（补打）");
    expect(receiptText).not.toContain("isReprint");
    expect(receipt.openDrawer).toBe(false);

    const kitchen = renderTemplate(
      "kitchen-default",
      {
        tableNo: "A01",
        orderNo: "SO-009",
        items: [{ name: "牛肉面", qty: 1 }],
        isReprint: true,
      },
      80,
    );
    const kitchenText = kitchen.lines.map((l) => (l.type === "text" ? l.text : "")).join("\n");
    expect(kitchenText).toContain("后 厨 单（补打）");
  });

  it("退款单：金额与原因", () => {
    const doc = renderTemplate(
      "refund-default",
      { orderNo: "SO-003", refundAmount: 32.5, reason: "菜品质量问题", operatorName: "李四" },
      80,
    );
    const text = doc.lines.map((line) => (line.type === "text" ? line.text : "")).join("\n");
    expect(text).toContain("退 款 单");
    expect(text).toContain("¥32.50");
    expect(text).toContain("菜品质量问题");
    expect(text).toContain("李四");
  });

  it("交班单：渠道汇总/应收/备用金/实收/长短款，长款短款平账三种措辞", () => {
    const base = {
      storeName: "望京店",
      cashierName: "王五",
      startedAt: "2026-12-19 08:00",
      endedAt: "2026-12-19 16:00",
      channels: [
        { name: "现金", count: 3, amount: 120.5 },
        { name: "微信", count: 2, amount: 66 },
      ],
      cashExpected: 120.5,
      cashFloat: 500,
      cashCounted: 630.5,
      remark: "交班给晚班",
    };
    const long = renderTemplate("shift-default", { ...base, cashDiff: 10 }, 80);
    const longText = long.lines
      .map((line) => (line.type === "text" ? line.text : `[${line.type}]`))
      .join("\n");
    expect(long.cut).toBe(true);
    expect(long.openDrawer).toBeUndefined();
    expect(longText).toContain("交 班 单");
    expect(longText).toContain("王五");
    expect(longText).toContain("现金（3笔）");
    expect(longText).toContain("¥120.50");
    expect(longText).toContain("微信（2笔）");
    expect(longText).toContain("备用金");
    expect(longText).toContain("¥500.00");
    expect(longText).toContain("长款 +¥10.00");
    expect(longText).toContain("备注：交班给晚班");

    const short = renderTemplate("shift-default", { ...base, cashDiff: -5.5 }, 58);
    const shortText = short.lines.map((line) => (line.type === "text" ? line.text : "")).join("\n");
    expect(shortText).toContain("短款 -¥5.50");
    expect(shortText).toContain("¥120.50");

    const even = renderTemplate("shift-default", { ...base, cashDiff: 0 }, 58);
    const evenText = even.lines.map((line) => (line.type === "text" ? line.text : "")).join("\n");
    expect(evenText).toContain("平账");
  });

  it("未知模板抛 TemplateError（调用方回执发出前失败交人工）", () => {
    expect(() => renderTemplate("unknown-template", {}, 80)).toThrow(TemplateError);
  });

  it("门店打印内容配置：抬头附注（最多 2 行）与自定义页脚生效，旧任务无配置走默认", () => {
    const settings = {
      headerNote: "北京市朝阳区望京街 1 号\n订餐电话 010-12345678\n第三行应被忽略",
      receiptFooter: "谢谢光临，欢迎再来",
      kitchenFooter: "请尽快出餐，谢谢师傅",
      receiptCopies: 1,
      kitchenCopies: 1,
    };
    const receipt = renderTemplate(
      "receipt-default",
      { storeName: "望京店", amount: 10, printSettings: settings },
      80,
    );
    const rLines = receipt.lines;
    const rText = rLines.map((line) => (line.type === "text" ? line.text : "")).join("\n");
    expect(rText).toContain("北京市朝阳区望京街 1 号");
    expect(rText).toContain("订餐电话 010-12345678");
    expect(rText).not.toContain("第三行应被忽略");
    expect(rText).toContain("谢谢光临，欢迎再来");
    expect(rText).not.toContain("谢谢惠顾");
    // 抬头附注居中
    const noteLine = rLines.find(
      (line) => line.type === "text" && line.text.includes("北京市朝阳区"),
    );
    expect(noteLine && noteLine.type === "text" ? noteLine.align : null).toBe("center");

    const kitchen = renderTemplate(
      "kitchen-default",
      { tableNo: "A1", items: [{ name: "鱼香肉丝", qty: 1 }], printSettings: settings },
      80,
    );
    const kText = kitchen.lines.map((line) => (line.type === "text" ? line.text : "")).join("\n");
    expect(kText).toContain("请尽快出餐，谢谢师傅");
    expect(kText).not.toContain("请尽快出餐\n");

    // 页脚置空 = 不打印页脚
    const noFooter = renderTemplate(
      "receipt-default",
      {
        storeName: "望京店",
        amount: 10,
        printSettings: { ...settings, receiptFooter: "", kitchenFooter: "" },
      },
      80,
    );
    const nfText = noFooter.lines.map((line) => (line.type === "text" ? line.text : "")).join("\n");
    expect(nfText).not.toContain("谢谢光临");
    const kitchenNoFooter = renderTemplate(
      "kitchen-default",
      { tableNo: "A1", printSettings: { ...settings, kitchenFooter: "" } },
      80,
    );
    expect(
      kitchenNoFooter.lines.map((line) => (line.type === "text" ? line.text : "")).join("\n"),
    ).not.toContain("请尽快出餐");

    // 旧任务无 printSettings：走默认页脚
    const legacy = renderTemplate("receipt-default", { storeName: "望京店", amount: 10 }, 80);
    expect(
      legacy.lines.map((line) => (line.type === "text" ? line.text : "")).join("\n"),
    ).toContain("谢谢惠顾，欢迎再次光临");
  });
});

describe("独立单据模板：加菜单 / 退菜单 / 预结单", () => {
  const textOf = (lines: Array<{ type: string; text?: string }>) =>
    lines.map((line) => (line.type === "text" ? line.text : "")).join("\n");

  it("加菜单：标题「加 菜 单」，带桌台/整单备注/后厨页脚，菜品不显示金额", () => {
    const doc = renderTemplate(
      "add-default",
      {
        orderNo: "SO-20261223-0002",
        tableNo: "A8",
        printedAt: "2026-12-23 18:30",
        remark: "少辣",
        items: [{ name: "宫保鸡丁", qty: 2, amount: 60 }],
        printSettings: {
          headerNote: "",
          receiptFooter: "谢谢光临",
          kitchenFooter: "加菜请尽快",
          receiptCopies: 1,
          kitchenCopies: 1,
        },
      },
      58,
    );
    const text = textOf(doc.lines);
    expect(text).toContain("加 菜 单");
    expect(text).toContain("A8");
    expect(text).toContain("SO-20261223-0002");
    expect(text).toContain("x2 宫保鸡丁");
    expect(text).not.toContain("¥60.00");
    expect(text).toContain("整单备注：少辣");
    expect(text).toContain("加菜请尽快");
    expect(doc.cut).toBe(true);
  });

  it("退菜单：只出退菜数量/原因/操作人，全部退完有整单撤下提示", () => {
    const doc = renderTemplate(
      "void-default",
      {
        orderNo: "SO-20261223-0002",
        tableNo: "A8",
        printedAt: "2026-12-23 18:40",
        operatorName: "王收银",
        reason: "顾客临时不要",
        items: [{ name: "宫保鸡丁", qty: 1, amount: 30 }],
        allVoided: true,
      },
      58,
    );
    const text = textOf(doc.lines);
    expect(text).toContain("退 菜 单");
    expect(text).toContain("x1 宫保鸡丁");
    expect(text).not.toContain("¥30.00");
    expect(text).toContain("退菜原因：顾客临时不要");
    expect(text).toContain("操作人");
    expect(text).toContain("王收银");
    expect(text).toContain("本单已全部退菜");
    expect(doc.openDrawer).toBeUndefined();
  });

  it("预结单：标题「预 结 单」，明细+应收合计+提示去收银台，不出现支付/实收/找零，不开钱箱", () => {
    const doc = renderTemplate(
      "precheck-default",
      {
        storeName: "望京店",
        orderNo: "SO-20261223-0002",
        tableNo: "A8",
        operatorName: "王收银",
        printedAt: "2026-12-23 18:50",
        totalAmount: 88.5,
        items: [
          { name: "宫保鸡丁", qty: 2, amount: 60 },
          { name: "酸梅汤", qty: 2, amount: 28.5 },
        ],
        printSettings: {
          headerNote: "望京街 1 号",
          receiptFooter: "谢谢光临",
          kitchenFooter: "",
          receiptCopies: 1,
          kitchenCopies: 1,
        },
      },
      80,
    );
    const text = textOf(doc.lines);
    expect(text).toContain("望京店");
    expect(text).toContain("望京街 1 号");
    expect(text).toContain("预 结 单");
    expect(text).toContain("¥88.50");
    expect(text).toContain("应收合计");
    expect(text).toContain("请至收银台结账");
    expect(text).toContain("谢谢光临");
    expect(text).not.toContain("支付方式");
    expect(text).not.toContain("实收");
    expect(text).not.toContain("找零");
    expect("openDrawer" in doc).toBe(false);
  });

  it("压桌单：标题「压 桌 单」，菜品核对不显示金额，带桌台/整单备注/页脚", () => {
    const doc = renderTemplate(
      "table-default",
      {
        orderNo: "SO-20261223-0003",
        tableNo: "B2",
        printedAt: "2026-12-23 19:00",
        remark: "免葱",
        items: [{ name: "鱼香肉丝", qty: 1, amount: 32 }],
        printSettings: {
          headerNote: "",
          receiptFooter: "谢谢光临",
          kitchenFooter: "请尽快出餐",
          receiptCopies: 1,
          kitchenCopies: 1,
        },
      },
      58,
    );
    const text = textOf(doc.lines);
    expect(text).toContain("压 桌 单");
    expect(text).toContain("B2");
    expect(text).toContain("x1 鱼香肉丝");
    expect(text).not.toContain("¥32.00");
    expect(text).toContain("整单备注：免葱");
    expect(text).toContain("请核对菜品");
    expect(text).toContain("谢谢光临");
  });

  it("四个新模板都已注册（isKnownTemplate）", () => {
    expect(isKnownTemplate("add-default")).toBe(true);
    expect(isKnownTemplate("void-default")).toBe(true);
    expect(isKnownTemplate("precheck-default")).toBe(true);
    expect(isKnownTemplate("table-default")).toBe(true);
  });
});
