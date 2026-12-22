import { StoreStaffOnly } from "@/src/core/navigation/store-staff-only";
import { ScheduleScreen } from "@/src/modules/schedule/screens/schedule-screen";

export default function ScheduleScreenRoute() {
  return (
    <StoreStaffOnly>
      <ScheduleScreen />
    </StoreStaffOnly>
  );
}
