import { StoreStaffOnly } from "@/src/core/navigation/store-staff-only";
import { AttendanceScreen } from "@/src/modules/attendance/screens/attendance-screen";

export default function AttendanceScreenRoute() {
  return (
    <StoreStaffOnly>
      <AttendanceScreen />
    </StoreStaffOnly>
  );
}
