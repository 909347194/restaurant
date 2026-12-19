-- 0014：订单收款审计（支付方式 / 收款人 / 实收 / 找零）
-- 背景：orders 只有 paid_at，资金日报能追到订单却追不到「谁收的、怎么收的、钱对不对得上」。
-- 边界：一期一单一次全额收款，字段落 orders，不建 payment_records；不接支付网关，不记第三方流水。
-- 历史数据：已收款订单的审计字段保持 NULL，如实留空，不回填编造值。

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS payment_method  varchar(16),
  ADD COLUMN IF NOT EXISTS paid_by         uuid REFERENCES employees(id),
  ADD COLUMN IF NOT EXISTS paid_by_name    varchar(32),
  ADD COLUMN IF NOT EXISTS received_amount numeric(10,2),
  ADD COLUMN IF NOT EXISTS change_amount   numeric(10,2);

-- 可空字段的约束用 DO 块保证重复执行安全（历史迁移不改，本文件自身可重放）。
DO $$
BEGIN
  ALTER TABLE orders ADD CONSTRAINT chk_orders_payment_method
    CHECK (payment_method IS NULL OR payment_method IN ('CASH','WECHAT','ALIPAY','CARD','OTHER'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE orders ADD CONSTRAINT chk_orders_received_amount
    CHECK (received_amount IS NULL OR received_amount >= 0);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE orders ADD CONSTRAINT chk_orders_change_amount
    CHECK (change_amount IS NULL OR change_amount >= 0);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

COMMENT ON COLUMN orders.payment_method IS '支付方式：CASH/WECHAT/ALIPAY/CARD/OTHER；历史订单为 NULL';
COMMENT ON COLUMN orders.paid_by IS '收款员工 ID，溯源用；历史订单为 NULL';
COMMENT ON COLUMN orders.paid_by_name IS '收款时员工姓名快照，改名不影响历史审计';
COMMENT ON COLUMN orders.received_amount IS '实收金额；服务端口径须 >= 订单金额';
COMMENT ON COLUMN orders.change_amount IS '找零 = 实收 - 订单金额，由服务端计算，不接受前端传入';
