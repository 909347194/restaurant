-- 日结对账（轻量对账）：非现金收款登记渠道交易流水号（微信 / 支付宝 / 银行卡的渠道凭证号），
-- 供日结时与渠道账单逐笔人工核对；对账清单会把渠道收款但未登记流水号的行标为「缺流水号」。
-- 可为空：现金无渠道流水号，历史订单也不回填。
ALTER TABLE orders ADD COLUMN IF NOT EXISTS channel_txn_no varchar(64);