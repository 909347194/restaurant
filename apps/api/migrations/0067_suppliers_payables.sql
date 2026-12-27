-- 供应商主数据 + 应付账款（采购入库自动生成应付，付款可分次登记）
-- 口径：一张采购单审核入库 → 一条应付（金额 = 采购单合计，归属入库日与门店，供应商取采购单快照）；
-- 应付只反映「欠供应商多少 / 本期付了多少现金」，不重复进损益（食材成本在入库时已计入）。
CREATE TABLE IF NOT EXISTS suppliers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name varchar(64) NOT NULL,
  contact_name varchar(32) NOT NULL DEFAULT '',
  phone varchar(32) NOT NULL DEFAULT '',
  note varchar(200) NOT NULL DEFAULT '',
  status varchar(16) NOT NULL DEFAULT 'ACTIVE',
  created_by uuid REFERENCES employees (id),
  created_by_name varchar(32) NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_suppliers_name UNIQUE (name),
  CONSTRAINT chk_suppliers_status CHECK (status IN ('ACTIVE', 'INACTIVE'))
);

-- 采购单挂供应商主数据（可空：兼容只填名称的历史单与临时供应商）
ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS supplier_id uuid REFERENCES suppliers (id);
CREATE INDEX IF NOT EXISTS idx_purchase_orders_supplier ON purchase_orders (supplier_id);

CREATE TABLE IF NOT EXISTS payables (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores (id) ON DELETE CASCADE,
  supplier_id uuid REFERENCES suppliers (id),
  -- 供应商名称快照：主数据改名或停用不影响历史应付
  supplier_name varchar(64) NOT NULL DEFAULT '',
  -- 一张采购单只生成一条应付，重复审核已被库存侧挡住
  purchase_order_id uuid UNIQUE REFERENCES purchase_orders (id) ON DELETE CASCADE,
  purchase_order_no varchar(32),
  amount numeric(14, 2) NOT NULL,
  -- 应付发生日 = 采购单审核入库日（北京自然日）
  biz_date date NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'UNPAID',
  note varchar(200) NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_payables_status CHECK (status IN ('UNPAID', 'PARTIAL', 'PAID')),
  CONSTRAINT chk_payables_amount CHECK (amount >= 0)
);

CREATE INDEX IF NOT EXISTS idx_payables_store_date ON payables (store_id, biz_date);
CREATE INDEX IF NOT EXISTS idx_payables_supplier ON payables (supplier_id);
CREATE INDEX IF NOT EXISTS idx_payables_status ON payables (status);

CREATE TABLE IF NOT EXISTS payable_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payable_id uuid NOT NULL REFERENCES payables (id) ON DELETE CASCADE,
  amount numeric(14, 2) NOT NULL,
  paid_on date NOT NULL,
  method varchar(16) NOT NULL DEFAULT 'BANK',
  note varchar(200) NOT NULL DEFAULT '',
  operator_id uuid REFERENCES employees (id),
  operator_name varchar(32) NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_payable_payments_amount CHECK (amount > 0),
  CONSTRAINT chk_payable_payments_method CHECK (method IN ('BANK', 'CASH', 'WECHAT', 'ALIPAY', 'OTHER'))
);

CREATE INDEX IF NOT EXISTS idx_payable_payments_payable ON payable_payments (payable_id, paid_on);

-- 新增权限码：seedRbacConfig 只做增量插入，这里显式补齐角色授权
-- supplier:manage 总部财务 + 超管；supplier:read 再加门店管理层（采购单选供应商）；
-- payable:manage 总部财务 + 超管（门店不参与付款登记）。
INSERT INTO role_permissions (role, permission) VALUES
  ('SUPER_ADMIN', 'supplier:manage'),
  ('FINANCE', 'supplier:manage'),
  ('SUPER_ADMIN', 'supplier:read'),
  ('FINANCE', 'supplier:read'),
  ('STORE_MANAGER', 'supplier:read'),
  ('MANAGER', 'supplier:read'),
  ('HEAD_CHEF', 'supplier:read'),
  ('DEPUTY_HEAD_CHEF', 'supplier:read'),
  ('SUPER_ADMIN', 'payable:manage'),
  ('FINANCE', 'payable:manage')
ON CONFLICT (role, permission) DO NOTHING;
