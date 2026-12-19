-- 0025：未收款订单行级退菜（划菜）
-- 设计：order_items 的下单快照原值（quantity / line_amount）永不改写，另记已退数量/金额；
-- 订单 orders.total_amount 同步改为「有效应收」（= Σ(line_amount - voided_amount)），
-- 收款、交班、销售报表直接读 orders.total_amount，口径天然一致（未收款改单不产生资金流水）。
-- 已收款订单的退菜/退款仍走 order_adjustments（资金已收，走售后冲减，报表净额扣除）。
ALTER TABLE order_items ADD COLUMN voided_quantity integer NOT NULL DEFAULT 0;
ALTER TABLE order_items ADD COLUMN voided_amount numeric(10,2) NOT NULL DEFAULT 0;
ALTER TABLE order_items ADD COLUMN void_reason varchar(200);
ALTER TABLE order_items ADD COLUMN voided_at timestamptz;
ALTER TABLE order_items ADD COLUMN voided_by_name varchar(32);
ALTER TABLE order_items ADD CONSTRAINT chk_order_items_voided_qty
  CHECK (voided_quantity >= 0 AND voided_quantity <= quantity);
ALTER TABLE order_items ADD CONSTRAINT chk_order_items_voided_amount
  CHECK (voided_amount >= 0 AND voided_amount <= line_amount);
COMMENT ON COLUMN order_items.voided_quantity IS '已退（划菜）数量：未收款订单划菜累计；有效数量 = quantity - voided_quantity';
COMMENT ON COLUMN order_items.voided_amount IS '已退（划菜）金额：按行快照折算；有效金额 = line_amount - voided_amount';
COMMENT ON COLUMN order_items.void_reason IS '最近一次划菜原因（仅未收款划菜有值）';
