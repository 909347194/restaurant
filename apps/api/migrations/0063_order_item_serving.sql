-- 0063：订单行上菜时间戳（桌台出餐状态由订单行实时派生，不落桌台状态字段）
-- 与订单状态机（CREATED→PAID→PREPARING→COMPLETED）正交：COMPLETED 是订单完成，不是"菜上齐"。
ALTER TABLE order_items
  ADD COLUMN IF NOT EXISTS served_at timestamptz,
  ADD COLUMN IF NOT EXISTS served_by uuid REFERENCES employees(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS served_by_name varchar(32);

CREATE INDEX IF NOT EXISTS idx_order_items_unserved
  ON order_items (order_id)
  WHERE served_at IS NULL;

COMMENT ON COLUMN order_items.served_at IS '上菜时间（员工在 App 标记已上）；null=未上；与订单状态机正交';
COMMENT ON COLUMN order_items.served_by IS '标记上菜的员工 ID（员工删除后置空，姓名快照保留）';
COMMENT ON COLUMN order_items.served_by_name IS '标记上菜的员工姓名快照';
