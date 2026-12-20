-- 0037：员工工资条（一条 = 一名员工一个月）+ 工资条明细项
-- 口径（用户 2026-12-21 确认）：工资按「月」出，员工端只读本人；应发项累加、扣款项累减，
-- 实发净额由服务端算好后落库（净额与明细同一次事务写入，避免展示与明细对不上）。
-- 金额统一 NUMERIC(12,2)：不做浮点累加，避免四舍五入差异。
CREATE TABLE IF NOT EXISTS payroll_statements (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id          UUID NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  employee_id       UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  -- 归属月：YYYY-MM（东八区自然月）；用 varchar 而非 date，避免「月初还是月末」的时区歧义
  period_month      VARCHAR(7) NOT NULL,
  status            VARCHAR(16) NOT NULL DEFAULT 'DRAFT',
  gross_amount      NUMERIC(12, 2) NOT NULL DEFAULT 0,
  deduction_amount  NUMERIC(12, 2) NOT NULL DEFAULT 0,
  net_amount        NUMERIC(12, 2) NOT NULL DEFAULT 0,
  paid_at           TIMESTAMPTZ,
  note              VARCHAR(120),
  created_by        UUID REFERENCES employees(id),
  updated_by        UUID REFERENCES employees(id),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_payroll_statements_month
    CHECK (period_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  CONSTRAINT chk_payroll_statements_status
    CHECK (status IN ('DRAFT', 'CONFIRMED', 'PAID')),
  -- 已发放必须带发放时间，未发放不得带（避免「待发放」却显示发放日期）
  CONSTRAINT chk_payroll_statements_paid_at
    CHECK ((status = 'PAID' AND paid_at IS NOT NULL) OR (status <> 'PAID' AND paid_at IS NULL))
);

-- 一名员工一个月最多一条工资单；财务重复核算走 ON CONFLICT (employee_id, period_month) DO UPDATE
CREATE UNIQUE INDEX IF NOT EXISTS uq_payroll_statements_emp_month
  ON payroll_statements (employee_id, period_month);
-- 员工翻月份：本人按月倒序取
CREATE INDEX IF NOT EXISTS idx_payroll_statements_emp_month
  ON payroll_statements (employee_id, period_month DESC);
-- 门店/财务按月汇总
CREATE INDEX IF NOT EXISTS idx_payroll_statements_store_month
  ON payroll_statements (store_id, period_month);

CREATE TABLE IF NOT EXISTS payroll_statement_items (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  statement_id  UUID NOT NULL REFERENCES payroll_statements(id) ON DELETE CASCADE,
  kind          VARCHAR(16) NOT NULL,
  category      VARCHAR(32) NOT NULL,
  -- 科目中文名快照：字典改名后历史工资单仍显示当时名称
  label         VARCHAR(40) NOT NULL,
  -- 始终非负；方向由 kind 决定（扣款项以「−」展示）
  amount        NUMERIC(12, 2) NOT NULL,
  sort_order    INTEGER NOT NULL DEFAULT 0,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_payroll_items_kind CHECK (kind IN ('EARNING', 'DEDUCTION')),
  CONSTRAINT chk_payroll_items_amount CHECK (amount >= 0)
);

CREATE INDEX IF NOT EXISTS idx_payroll_items_statement
  ON payroll_statement_items (statement_id, sort_order);
