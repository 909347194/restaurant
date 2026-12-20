import { ScreenScroll } from "@/src/core/ui/screen";
import { ScreenHeader } from "@/src/core/ui/screen-header";
import { PayrollPanel } from "../components/payroll-panel";

/** 工作台「工资」二级页：直接复用考勤 Tab 里的同一个面板（一份 UI，两处入口） */
export function PayrollScreen() {
  return (
    <ScreenScroll>
      <ScreenHeader title="我的工资" description="按月查看应发、扣款与实发 · 只读" />
      <PayrollPanel className="mt-0 px-4 pb-8" />
    </ScreenScroll>
  );
}
