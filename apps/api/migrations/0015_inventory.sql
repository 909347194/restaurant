-- 0015：采购入库 + 库存台账（任务一第一阶段）。
-- 背景：此前下单不扣库存、成本分析页标「待接入」。本迁移先建立库存与采购入库骨架：
--   采购单（草稿→审核入库）→ 写库存流水 → 更新门店×商品账面与移动加权平均成本。
-- 边界：本迁移不含销售扣减 / 退菜冲回 / 盘点（后续任务接入）；不建 BOM/批次/效期。
-- 销售扣减等流水类型已在 shared 常量预留，历史数据从采购入库开始，如实留空其余类型。

CREATE TABLE IF NOT EXISTS purchase_orders (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_no        varchar(32) NOT NULL UNIQUE,
  store_id        uuid NOT NULL REFERENCES stores(id),
  supplier_name   varchar(64),
  status          varchar(16) NOT NULL DEFAULT 'DRAFT',
  total_amount    numeric(10,2) NOT NULL DEFAULT 0,
  note            varchar(200),
  operator_id     uuid NOT NULL REFERENCES employees(id),
  operator_name   varchar(32) NOT NULL,
  approved_by     uuid REFERENCES employees(id),
  approved_by_name varchar(32),
  approved_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_purchase_order_status CHECK (status in ('DRAFT','APPROVED'))
);

CREATE INDEX IF NOT EXISTS idx_purchase_orders_store ON purchase_orders (store_id);
CREATE INDEX IF NOT EXISTS idx_purchase_orders_status ON purchase_orders (status);
CREATE INDEX IF NOT EXISTS idx_purchase_orders_created_at ON purchase_orders (created_at);

CREATE TABLE IF NOT EXISTS purchase_order_items (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_order_id uuid NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  goods_id          uuid NOT NULL REFERENCES goods(id),
  goods_name        varchar(64) NOT NULL,
  unit              varchar(16) NOT NULL,
  quantity          numeric(12,3) NOT NULL CHECK (quantity > 0),
  unit_cost         numeric(10,2) NOT NULL CHECK (unit_cost > 0),
  amount            numeric(12,2) NOT NULL CHECK (amount > 0),
  created_at        timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_purchase_items_order ON purchase_order_items (purchase_order_id);



-- 库存账面：门店 × 商品唯一一行；数量非负，平均成本非负。
CREATE TABLE IF NOT EXISTS inventories (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id   uuid NOT NULL REFERENCES stores(id),
  goods_id   uuid NOT NULL REFERENCES goods(id),
  quantity   numeric(12,3) NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  avg_cost   numeric(10,4) NOT NULL DEFAULT 0 CHECK (avg_cost >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_inventories_store_goods UNIQUE (store_id, goods_id)
);

CREATE INDEX IF NOT EXISTS idx_inventories_store ON inventories (store_id);
CREATE INDEX IF NOT EXISTS idx_inventories_goods ON inventories (goods_id);



-- 库存流水：每次增减必留痕，ref 指向来源单据（采购单 / 后续订单 / 盘点单）。
CREATE TABLE IF NOT EXISTS inventory_movements (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id      uuid NOT NULL REFERENCES stores(id),
  goods_id      uuid NOT NULL REFERENCES goods(id),
  type          varchar(16) NOT NULL,
  qty_delta     numeric(12,3) NOT NULL,
  avg_cost_after numeric(10,4) NOT NULL DEFAULT 0,
  ref_type      varchar(32),
  ref_id        uuid,
  operator_id   uuid NOT NULL REFERENCES employees(id),
  operator_name varchar(32) NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_inventory_movements_store_goods ON inventory_movements (store_id, goods_id);
CREATE INDEX IF NOT EXISTS idx_inventory_movements_type ON inventory_movements (type);
CREATE INDEX IF NOT EXISTS idx_inventory_movements_created_at ON inventory_movements (created_at);

DO $$
BEGIN
  ALTER TABLE inventory_movements ADD CONSTRAINT chk_inventory_movement_type
    CHECK (type in ('PURCHASE','SALE','RETURN','COUNT_ADJUST'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

COMMENT ON TABLE inventories IS '门店×商品库存账面；数量为参考值，沽清以店员手工置为准';
COMMENT ON COLUMN inventories.avg_cost IS '移动加权平均成本；采购审核入库时重算';
COMMENT ON TABLE inventory_movements IS '库存增减流水；所有库存变动在此留痕，供对账与下钻';
COMMENT ON COLUMN inventory_movements.ref_type IS '来源类型：PURCHASE_ORDER / ORDER / STOCK_COUNT（后续接入）';
