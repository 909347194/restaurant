-- 0027：资金操作复核（退款 / 免单双人留痕）
-- 1) 员工独立资金复核 PIN（scrypt 哈希，与登录密码隔离）；
-- 2) 售后调整单与操作日志补复核人字段（双人：操作人 + 经理复核人）；
-- 3) 退款/退菜纳入 operation_logs 审计留痕（action 常量已在 shared 定义，库层不设枚举约束，
--    与 0023 一致——新动作类型无需改表）。

ALTER TABLE employees
  ADD COLUMN IF NOT EXISTS fund_pin_hash text;

ALTER TABLE order_adjustments
  ADD COLUMN IF NOT EXISTS approver_id uuid REFERENCES employees(id),
  ADD COLUMN IF NOT EXISTS approver_name varchar(32);

CREATE INDEX IF NOT EXISTS idx_order_adjustments_approver ON order_adjustments (approver_id);

ALTER TABLE operation_logs
  ADD COLUMN IF NOT EXISTS approver_id uuid REFERENCES employees(id),
  ADD COLUMN IF NOT EXISTS approver_name varchar(32);
