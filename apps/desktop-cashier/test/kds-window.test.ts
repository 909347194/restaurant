/**
 * 后厨第二屏选屏纯函数单测：不依赖 Electron，注入假显示器验证落点策略。
 * 门店常见形态：一台电脑 + 一块外接后厨屏 → 优先外接屏；无外接屏退回主屏全屏。
 */
import { describe, expect, it } from "vitest";
import { pickKdsPlacement, type DisplayLike } from "../electron/kds-window.js";

const display = (
  id: number,
  bounds: DisplayLike["bounds"],
  flags: { internal?: boolean; primary?: boolean } = {},
): DisplayLike => ({ id, bounds, ...flags });

const full = { x: 0, y: 0, width: 1920, height: 1080 };

describe("pickKdsPlacement：选屏策略", () => {
  it("无显示器时返回 null（调用方有默认全屏兜底）", () => {
    expect(pickKdsPlacement([])).toBeNull();
  });

  it("单屏：退回该屏全尺寸并全屏", () => {
    const result = pickKdsPlacement([display(0, full, { internal: true, primary: true })]);
    expect(result).toEqual({ ...full, fullscreen: true });
  });

  it("双屏：优先外接屏（internal=false），用其 bounds", () => {
    const external = { x: 1920, y: 0, width: 1280, height: 1024 };
    const result = pickKdsPlacement([
      display(0, full, { internal: true, primary: true }),
      display(1, external, { internal: false, primary: false }),
    ]);
    expect(result).toEqual({ ...external, fullscreen: true });
  });

  it("外接屏不在第一位也能选中", () => {
    const external = { x: -1280, y: 0, width: 1280, height: 800 };
    const result = pickKdsPlacement([
      display(0, full, { internal: true, primary: true }),
      display(1, external, { internal: false, primary: false }),
    ]);
    expect(result?.x).toBe(-1280);
    expect(result?.width).toBe(1280);
  });

  it("旧版 Display 无 internal 字段时，按 primary=false 识别外接屏", () => {
    const external = { x: 1920, y: 0, width: 1440, height: 900 };
    const result = pickKdsPlacement([
      display(0, full, { primary: true }),
      display(1, external, { primary: false }),
    ]);
    expect(result).toEqual({ ...external, fullscreen: true });
  });

  it("internal 与 primary 冲突时以 internal 为准（新版字段优先）", () => {
    const external = { x: 1920, y: 0, width: 1280, height: 1024 };
    const result = pickKdsPlacement([
      display(0, full, { internal: true, primary: false }),
      display(1, external, { internal: false, primary: true }),
    ]);
    expect(result?.x).toBe(1920);
  });

  it("全是内屏时退回第一块（无外接屏场景）", () => {
    const result = pickKdsPlacement([
      display(0, full, { internal: true, primary: true }),
      display(1, { x: 1920, y: 0, width: 800, height: 600 }, { internal: true }),
    ]);
    expect(result).toEqual({ ...full, fullscreen: true });
  });

  it("字段全缺（老 Display 或测试注入）时退回第一块，不抛错", () => {
    const result = pickKdsPlacement([display(0, full)]);
    expect(result).toEqual({ ...full, fullscreen: true });
  });

  it("所有落点都强制 fullscreen=true（后厨看板常占满屏）", () => {
    for (const displays of [
      [display(0, full, { internal: true })],
      [display(0, full, { internal: true }), display(1, full, { internal: false })],
    ]) {
      expect(pickKdsPlacement(displays)?.fullscreen).toBe(true);
    }
  });
});
