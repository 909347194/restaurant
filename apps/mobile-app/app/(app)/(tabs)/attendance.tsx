import { StoreStaffOnly } from "@/src/core/navigation/store-staff-only";
import { AttendanceScreen } from "@/src/modules/attendance/screens/attendance-screen";

export default function AttendanceTabScreen() {
  return (
    <StoreStaffOnly>
      <AttendanceScreen />
    </StoreStaffOnly>
  );
}
