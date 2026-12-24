-- 桌台下单后的「等叫 / 叫起」：订单级记录，桌台级一键批量。
-- hold_at 非空且 called_at 为空 = 等叫（后厨暂不制作）；
-- 叫起后写入 called_at，KDS 等待时间从 called_at 重新起算。
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS hold_at timestamptz,
  ADD COLUMN IF NOT EXISTS called_at timestamptz;