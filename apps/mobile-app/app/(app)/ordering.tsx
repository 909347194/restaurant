import { StoreStaffOnly } from "@/src/core/navigation/store-staff-only";
import { OrderingScreen } from "@/src/modules/ordering/screens/ordering-screen";

export default function OrderingScreenRoute() {
  return (
    <StoreStaffOnly>
      <OrderingScreen />
    </StoreStaffOnly>
  );
}
