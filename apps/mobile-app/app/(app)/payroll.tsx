import { StoreStaffOnly } from "@/src/core/navigation/store-staff-only";
import { PayrollScreen } from "@/src/modules/payroll/screens/payroll-screen";

export default function PayrollScreenRoute() {
  return (
    <StoreStaffOnly>
      <PayrollScreen />
    </StoreStaffOnly>
  );
}
