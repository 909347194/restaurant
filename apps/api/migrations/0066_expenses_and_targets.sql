-- 期间费用（直接归属门店，不做跨店分摊）+ 门店月度目标（营收 / 食材率 / 人工率 / 净利）
-- 期间费用是「期间成本」，不进食材成本、不进库存，只用于把贡献毛利算到门店净利润：
--   门店净利润 = 净销售额 − 食材成本 − 人员成本 − 期间费用（房租、水电燃气、折旧、平台抽佣、营销推广、其他）。
CREATE TABLE IF NOT EXISTS expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- 费用直接归属门店：录入时必须选门店，不做总部费用跨店分摊
  store_id uuid NOT NULL REFERENCES stores (id) ON DELETE CASCADE,
  category varchar(24) NOT NULL,
  amount numeric(14, 2) NOT NULL,
  -- 费用归属日（北京自然日）：按归属日落区间，不按录入时间
  incurred_on date NOT NULL,
  note varchar(200) NOT NULL DEFAULT '',
  created_by uuid REFERENCES employees (id),
  created_by_name varchar(32) NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_expenses_category CHECK (
    category IN ('RENT', 'UTILITIES', 'DEPRECIATION', 'PLATFORM_COMMISSION', 'MARKETING', 'OTHER')
  ),
  CONSTRAINT chk_expenses_amount CHECK (amount >= 0)
);

CREATE INDEX IF NOT EXISTS idx_expenses_store_date ON expenses (store_id, incurred_on);

CREATE TABLE IF NOT EXISTS store_targets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores (id) ON DELETE CASCADE,
  -- 目标月份 YYYY-MM（北京自然月）
  period_month varchar(7) NOT NULL,
  revenue_target numeric(14, 2) NOT NULL,
  -- 成本率目标为百分数（如 35.00 = 35%）；为空表示该店本月不考核该项
  food_cost_rate_target numeric(6, 2),
  labor_rate_target numeric(6, 2),
  -- 净利润目标允许为负（月度亏损预算）
  net_profit_target numeric(14, 2),
  updated_by uuid REFERENCES employees (id),
  updated_by_name varchar(32) NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_store_targets_store_month UNIQUE (store_id, period_month),
  CONSTRAINT chk_store_targets_month CHECK (period_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  CONSTRAINT chk_store_targets_revenue CHECK (revenue_target >= 0),
  CONSTRAINT chk_store_targets_food_rate CHECK (
    food_cost_rate_target IS NULL OR (food_cost_rate_target >= 0 AND food_cost_rate_target <= 100)
  ),
  CONSTRAINT chk_store_targets_labor_rate CHECK (
    labor_rate_target IS NULL OR (labor_rate_target >= 0 AND labor_rate_target <= 100)
  )
);

CREATE INDEX IF NOT EXISTS idx_store_targets_month ON store_targets (period_month);