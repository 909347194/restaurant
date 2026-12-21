import { beforeEach, describe, expect, it } from "vitest";

import { isTabBarHidden, useTabBarVisibility } from "@/src/core/navigation/tab-bar-visibility";

describe("底部 Tab 栏隐藏开关（子流程让位）", () => {
  beforeEach(() => {
    useTabBarVisibility.setState({ hiddenBy: 0 });
  });

  it("默认不隐藏", () => {
    expect(isTabBarHidden(useTabBarVisibility.getState())).toBe(false);
  });

  it("引用计数：子流程里再弹一层浮层，内层关闭不会提前把底栏叫回来", () => {
    useTabBarVisibility.getState().hide(); // 进入选桌 / 外带子流程
    useTabBarVisibility.getState().hide(); // 子流程里再弹规格 / 收款浮层
    expect(useTabBarVisibility.getState().hiddenBy).toBe(2);
    expect(isTabBarHidden(useTabBarVisibility.getState())).toBe(true);

    useTabBarVisibility.getState().show(); // 内层浮层关闭
    expect(isTabBarHidden(useTabBarVisibility.getState())).toBe(true);

    useTabBarVisibility.getState().show(); // 退出子流程
    expect(isTabBarHidden(useTabBarVisibility.getState())).toBe(false);
  });

  it("多抵消一次不会把计数压成负数", () => {
    useTabBarVisibility.getState().show();
    expect(useTabBarVisibility.getState().hiddenBy).toBe(0);
    expect(isTabBarHidden(useTabBarVisibility.getState())).toBe(false);
  });
});
