-- 0060：分厨打印路由 + 独立单据开关
-- 1) print_routing_rules：分类 / 单品 → 后厨档口打印机（kind=KITCHEN）；单品优先于分类，分类沿分类树继承
CREATE TABLE IF NOT EXISTS print_routing_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  scope varchar(16) NOT NULL,
  category_id uuid REFERENCES categories(id) ON DELETE CASCADE,
  goods_id uuid REFERENCES goods(id) ON DELETE CASCADE,
  printer_id uuid NOT NULL REFERENCES print_printers(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_print_routing_scope CHECK (scope IN ('CATEGORY','GOODS')),
  CONSTRAINT chk_print_routing_target CHECK (
    (scope = 'CATEGORY' AND category_id IS NOT NULL AND goods_id IS NULL)
    OR (scope = 'GOODS' AND goods_id IS NOT NULL AND category_id IS NULL)
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_print_routing_category
  ON print_routing_rules (store_id, category_id) WHERE scope = 'CATEGORY';
CREATE UNIQUE INDEX IF NOT EXISTS uq_print_routing_goods
  ON print_routing_rules (store_id, goods_id) WHERE scope = 'GOODS';
CREATE INDEX IF NOT EXISTS idx_print_routing_store ON print_routing_rules (store_id);

-- 2) 独立单据开关：加菜单 / 退菜单 / 预结单（默认全开，与既有行为兼容）
ALTER TABLE print_settings
  ADD COLUMN IF NOT EXISTS add_ticket_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS void_ticket_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS precheck_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS table_ticket_enabled boolean NOT NULL DEFAULT true;
