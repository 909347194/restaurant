/**
 * 购物车会话级持久化单测：按桌台会话分键、损坏数据丢弃、登出清空。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CartLine } from "../src/modules/order/cart";
import { clearAllCarts, loadCart, saveCart } from "../src/modules/order/cart-storage";

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  getItem(key: string) {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  key(index: number) {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  setItem(key: string, value: string) {
    this.map.set(key, value);
  }
}

const line = (key: string): CartLine => ({
  key,
  storeGoodsId: "sg-1",
  goodsName: "宫保鸡丁",
  unit: "份",
  pricingType: "FIXED",
  basePrice: 38,
  skuId: null,
  skuName: null,
  optionIds: [],
  optionNames: [],
  priceAdjust: 0,
  qty: 2,
  weight: 0,
  remark: "",
});

describe("cart-storage", () => {
  beforeEach(() => {
    vi.stubGlobal("sessionStorage", new MemoryStorage());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("按桌台会话分键存取，不同桌互不串", () => {
    saveCart("session-a", [line("a")]);
    saveCart("session-b", [line("b1"), line("b2")]);
    expect(loadCart("session-a").map((l) => l.key)).toEqual(["a"]);
    expect(loadCart("session-b").map((l) => l.key)).toEqual(["b1", "b2"]);
    expect(loadCart("session-unknown")).toEqual([]);
  });

  it("保存空车即删除对应键", () => {
    saveCart("session-a", [line("a")]);
    saveCart("session-a", []);
    expect(sessionStorage.getItem("pos_cart:session-a")).toBeNull();
  });

  it("损坏或字段不全的缓存被丢弃而不是抛错", () => {
    sessionStorage.setItem("pos_cart:bad-json", "{not json");
    sessionStorage.setItem("pos_cart:partial", JSON.stringify([{ key: "ok" }, line("good")]));
    expect(loadCart("bad-json")).toEqual([]);
    expect(loadCart("partial").map((l) => l.key)).toEqual(["good"]);
  });

  it("clearAllCarts 只清购物车键，不动其它会话数据", () => {
    saveCart("session-a", [line("a")]);
    saveCart("session-b", [line("b")]);
    sessionStorage.setItem("pos_login_at", "123");
    clearAllCarts();
    expect(loadCart("session-a")).toEqual([]);
    expect(loadCart("session-b")).toEqual([]);
    expect(sessionStorage.getItem("pos_login_at")).toBe("123");
  });
});