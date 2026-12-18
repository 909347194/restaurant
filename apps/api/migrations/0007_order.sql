-- 0007：订单最小闭环（orders + order_items 快照）
-- 背景：系统从「配置系统」补上经营闭环；见 docs/design/2026-12-19-订单最小闭环设计.md。
-- 一期边界：不建桌台表（桌号仅文本）、不接支付网关（收款是手动状态流转）、不扣库存、不做退菜退款。
-- 快照原则：订单行写死下单时的商品名/单价/计价口径/金额，不随主数据变化；
--   store_goods_id / goods_id 仅溯源，不加级联删除，商品清理不破坏历史订单。

-- 订单头
CREATE TABLE IF NOT EXISTS orders (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_no      varchar(32) NOT NULL UNIQUE,
  store_id      uuid NOT NULL REFERENCES stores(id),
  status        varchar(16) NOT NULL DEFAULT 'CREATED'
                CHECK (status IN ('CREATED','PAID','COMPLETED','CANCELLED')),
  dine_type     varchar(16) NOT NULL DEFAULT 'DINE_IN'
                CHECK (dine_type IN ('DINE_IN','TAKEOUT')),
  table_no      varchar(16),
  total_amount  numeric(10,2) NOT NULL CHECK (total_amount >= 0),
  created_by    uuid NOT NULL REFERENCES employees(id),
  remark        varchar(200),
  created_at    timestamptz NOT NULL DEFAULT now(),
  paid_at       timestamptz,
  completed_at  timestamptz,
  cancelled_at  timestamptz,
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_orders_store ON orders (store_id);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders (status);
CREATE INDEX IF NOT EXISTS idx_orders_created_at ON orders (created_at);

-- 订单行（快照）：名称/单价/计价口径/金额全部写死，不 JOIN 实时主数据
CREATE TABLE IF NOT EXISTS order_items (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id       uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  line_no        integer NOT NULL,
  -- 溯源字段：无外键，商品删除后订单行仍完整
  store_goods_id uuid,
  goods_id       uuid,
  -- 快照字段
  goods_name     varchar(64) NOT NULL,
  unit_price     numeric(10,2) NOT NULL CHECK (unit_price >= 0),
  pricing_type   varchar(16) NOT NULL CHECK (pricing_type IN ('FIXED','WEIGHTED')),
  unit           varchar(16) NOT NULL,
  quantity       integer NOT NULL DEFAULT 1 CHECK (quantity >= 1),
  weight         numeric(10,3) CHECK (weight IS NULL OR weight > 0),
  line_amount    numeric(10,2) NOT NULL CHECK (line_amount >= 0),
  remark         varchar(100),
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (order_id, line_no)
);
CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items (order_id);

COMMENT ON TABLE orders IS '订单头：状态机 CREATED→PAID→COMPLETED，另 CANCELLED；总额落库定值';
COMMENT ON TABLE order_items IS '订单行快照：下单时写死名称/单价/计价口径/金额，不随商品主数据变化';
COMMENT ON COLUMN order_items.store_goods_id IS '溯源用门店商品ID，无外键；删除后订单行仍完整';
COMMENT ON COLUMN order_items.weight IS '称重商品重量（手工录入），单位与 unit 一致；计件商品为 NULL';
