-- 0024：门店级「出单时机」开关（后厨单 KITCHEN 何时下发打印）
-- ON_ORDER：落单即出后厨单（正餐先吃后付；加菜即出加菜单）——默认，历史门店按此口径；
-- ON_PAY：收款后才出后厨单（快餐/茶饮先付后吃，避免未收款先出餐）。
-- 结账单（RECEIPT）不受开关影响，恒在收款成功时出；退款单（REFUND）恒在售后登记时出。
ALTER TABLE stores ADD COLUMN kitchen_print_timing varchar(16) NOT NULL DEFAULT 'ON_ORDER';
ALTER TABLE stores ADD CONSTRAINT chk_stores_kitchen_print_timing
  CHECK (kitchen_print_timing IN ('ON_ORDER','ON_PAY'));
COMMENT ON COLUMN stores.kitchen_print_timing IS '出单时机：ON_ORDER=落单即出后厨单；ON_PAY=收款后出后厨单';
