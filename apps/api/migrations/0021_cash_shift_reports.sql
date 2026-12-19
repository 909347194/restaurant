-- 0021：交班记录（轻量班次交接，含长短款）。
-- 渠道汇总与长短款全部由服务端按收款审计聚合计算，前端只提交时间窗、备用金与实收现金盘点。
-- 长短款 = 实收现金 - 备用金 - 应收现金；严禁以长补短，如实落库。

CREATE TABLE IF NOT EXISTS cash_shift_reports (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id        uuid NOT NULL REFERENCES stores(id),
  cashier_id      uuid NOT NULL REFERENCES employees(id),
  cashier_name    varchar(32) NOT NULL,
  started_at      timestamptz NOT NULL,
  ended_at        timestamptz NOT NULL,
  cash_expected   numeric(12, 2) NOT NULL,
  cash_float      numeric(12, 2) NOT NULL,
  cash_counted    numeric(12, 2) NOT NULL,
  cash_diff       numeric(12, 2) NOT NULL,
  channel_summary jsonb NOT NULL DEFAULT '[]'::jsonb,
  remark          varchar(200),
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_cash_shift_window CHECK (ended_at >= started_at),
  CONSTRAINT chk_cash_shift_float CHECK (cash_float >= 0),
  CONSTRAINT chk_cash_shift_counted CHECK (cash_counted >= 0)
);

CREATE INDEX IF NOT EXISTS idx_cash_shift_reports_store ON cash_shift_reports (store_id, created_at);
CREATE INDEX IF NOT EXISTS idx_cash_shift_reports_window ON cash_shift_reports (store_id, started_at, ended_at);

COMMENT ON COLUMN cash_shift_reports.cashier_name IS '收银员姓名快照（员工改名后历史交班单不变）';
COMMENT ON COLUMN cash_shift_reports.cash_expected IS '应收现金 = 时间窗内现金渠道收款合计（服务端算）';
COMMENT ON COLUMN cash_shift_reports.cash_diff IS '长短款 = 实收现金 - 备用金 - 应收现金（服务端算，正数长款负数短款）';
COMMENT ON COLUMN cash_shift_reports.channel_summary IS '各渠道笔数/收款金额/找零快照（含零值渠道，固定顺序）';
