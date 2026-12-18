-- 0009：KDS 后厨接单状态（订单头加 PREPARING）
-- 背景：见 docs/design/2026-12-19-KDS后厨设计.md。
-- 不做订单项五态：一期订单行是快照，没有独立生命周期；一单整体流转即可。
-- 保留 PAID→COMPLETED 直连，兼容不需要「接单」一步的小店。

ALTER TABLE orders ADD COLUMN IF NOT EXISTS preparing_at timestamptz;

ALTER TABLE orders DROP CONSTRAINT IF EXISTS chk_orders_status;
ALTER TABLE orders ADD CONSTRAINT chk_orders_status
  CHECK (status IN ('CREATED','PAID','PREPARING','COMPLETED','CANCELLED'));

COMMENT ON COLUMN orders.preparing_at IS '后厨接单时间：PAID→PREPARING 时写入';
