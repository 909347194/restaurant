import { describe, expect, it } from "vitest";
import { renderTemplate, TemplateError, columnsFor, displayWidth, fitWidth, padRow } from "../electron/print-bridge/templates";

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
    const text = doc.lines.map((line) => (line.type === "text" ? line.text : `[${line.type}]`)).join("\n");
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
    const text = doc.lines.map((line) => (line.type === "text" ? line.text : `[${line.type}]`)).join("\n");
    expect(text).toContain("后 厨 单");
    expect(text).toContain("B12");
    expect(text).toContain("x1 水煮鱼（微辣）");
    expect(text).toContain("整单备注：先上凉菜");
    expect(text).not.toContain("¥");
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

  it("未知模板抛 TemplateError（调用方回执发出前失败交人工）", () => {
    expect(() => renderTemplate("unknown-template", {}, 80)).toThrow(TemplateError);
  });
});
