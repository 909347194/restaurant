-- 0008：商品二期——规格 SKU / 选项组 Modifier / 订单行快照扩展
-- 背景：见 docs/design/2026-12-19-商品模型二期.md。
-- 决策 D6：SKU 采用「基准价 + 差价」模型，价格范围仍在商品层（goods.min/max + store_goods.price），
--   不改 0003 触发器、不改一期改价入口；规格差价由总部定义，门店只调基准价。
-- 决策 D9：订单行新增规格/选项快照字段；溯源 ID 无外键级联，历史订单不因主数据删除而损坏。

-- 商品规格：大份/小份/杯型等；price_adjust 为相对基准价的差价，可正可负
CREATE TABLE IF NOT EXISTS goods_skus (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  goods_id      uuid NOT NULL REFERENCES goods(id) ON DELETE CASCADE,
  code          varchar(32) NOT NULL,
  name          varchar(32) NOT NULL,
  price_adjust  numeric(10,2) NOT NULL DEFAULT 0,
  sort_order    integer NOT NULL DEFAULT 0,
  status        varchar(16) NOT NULL DEFAULT 'ENABLED'
                CHECK (status IN ('ENABLED','DISABLED')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (goods_id, code)
);
CREATE INDEX IF NOT EXISTS idx_goods_skus_goods ON goods_skus (goods_id);
COMMENT ON TABLE goods_skus IS '商品规格：相对基准价的差价，总部维护；门店只调基准价';
COMMENT ON COLUMN goods_skus.price_adjust IS '相对 store_goods.price 的差价，正=加价，负=减价';

-- 选项组：辣度/加料/温度；单选或多选，可设必选
CREATE TABLE IF NOT EXISTS option_groups (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  goods_id     uuid NOT NULL REFERENCES goods(id) ON DELETE CASCADE,
  name         varchar(32) NOT NULL,
  select_mode  varchar(16) NOT NULL DEFAULT 'SINGLE'
               CHECK (select_mode IN ('SINGLE','MULTIPLE')),
  required     boolean NOT NULL DEFAULT false,
  sort_order   integer NOT NULL DEFAULT 0,
  status       varchar(16) NOT NULL DEFAULT 'ENABLED'
               CHECK (status IN ('ENABLED','DISABLED')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (goods_id, name)
);
CREATE INDEX IF NOT EXISTS idx_option_groups_goods ON option_groups (goods_id);
COMMENT ON TABLE option_groups IS '选项组：单选(SINGLE)/多选(MULTIPLE)，可加价但不生成SKU';

-- 选项：微辣/加蛋/去冰；price_adjust 累加进订单行单价
CREATE TABLE IF NOT EXISTS options (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id      uuid NOT NULL REFERENCES option_groups(id) ON DELETE CASCADE,
  name          varchar(32) NOT NULL,
  price_adjust  numeric(10,2) NOT NULL DEFAULT 0,
  sort_order    integer NOT NULL DEFAULT 0,
  status        varchar(16) NOT NULL DEFAULT 'ENABLED'
                CHECK (status IN ('ENABLED','DISABLED')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (group_id, name)
);
CREATE INDEX IF NOT EXISTS idx_options_group ON options (group_id);
COMMENT ON TABLE options IS '选项：可加价，下单时写快照，不生成SKU';

-- 订单行快照扩展：规格名/差价 + 选项快照数组；溯源 ID 无外键
ALTER TABLE order_items
  ADD COLUMN IF NOT EXISTS sku_id           uuid,
  ADD COLUMN IF NOT EXISTS sku_name         varchar(32),
  ADD COLUMN IF NOT EXISTS sku_price_adjust numeric(10,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS modifiers_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb;
COMMENT ON COLUMN order_items.sku_id IS '溯源用规格ID，无外键；历史订单不因规格删除而损坏';
COMMENT ON COLUMN order_items.modifiers_snapshot IS '选项快照数组：[{groupId,groupName,optionId,optionName,priceAdjust}]';
