import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (relative: string) => readFileSync(resolve(__dirname, "../", relative), "utf8");

describe("考勤页定位打卡说明收进参数提示图标", () => {
  const screen = read("src/modules/attendance/screens/attendance-screen.tsx");
  const helpTip = read("src/core/ui/help-tip.tsx");

  it("打卡动作卡不再常驻规则段落，改为今日卡标题行的 HelpTip 小图标", () => {
    expect(screen).toContain("定位打卡说明");
    expect(screen).toContain("<HelpTip");
    expect(screen).toContain("text={punchRuleText}");
    expect(screen).not.toContain("MapPin");
    expect(screen).not.toContain("flex-row justify-end");
  });

  it("到店签到并入今日卡，不再单独占一张卡片或一行图标", () => {
    const todayStart = screen.indexOf("今日卡：");
    const todayEnd = screen.indexOf("本月考勤：月历", todayStart);
    const todayBlock = screen.slice(todayStart, todayEnd);
    expect(todayBlock.length).toBeGreaterThan(0);
    expect(todayBlock.match(/border-border\/70 bg-card/g)?.length).toBe(1);
    expect(todayBlock).toContain("<HelpTip");
    expect(todayBlock).toContain('accessibilityLabel={nextAction === "CLOCK_IN" ? "到店签到"');
  });

  it("规则文案仍完整保留在提示内容里（围栏 / 跨店 / 服务端记时）", () => {
    expect(screen).toContain("任一门店 ${radius} 米范围内都能打卡");
    expect(screen).toContain("借调 / 跨店支援同样记录");
    expect(screen).toContain("时间由服务端记录，员工不可修改");
    expect(screen).toContain("公司还没有门店配置围栏坐标");
  });

  it("HelpTip 默认收起，点按或长按才显示，并支持点空白/关闭收起", () => {
    expect(helpTip).toContain("onPress={show}");
    expect(helpTip).toContain("onLongPress={show}");
    expect(helpTip).toContain("accessibilityHint=\"点按或长按查看说明\"");
    expect(helpTip).toContain("<Modal");
    expect(helpTip).toContain("onPress={close}");
    expect(helpTip).toContain("measureInWindow");
  });
});