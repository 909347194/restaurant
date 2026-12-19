-- 0013：订单售后调整。退款/退菜/折扣是资金调整事件，不改订单主状态机；
-- 历史订单快照与历史销售额口径保持不变，净额由调整记录派生。
CREATE TABLE IF NOT EXISTS order_adjustments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id      uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  store_id      uuid NOT NULL REFERENCES stores(id),
  type          varchar(16) NOT NULL,
  amount        numeric(10,2) NOT NULL CHECK (amount > 0),
  reason        varchar(200) NOT NULL,
  operator_id   uuid NOT NULL REFERENCES employees(id),
  operator_name varchar(32) NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_order_adjustment_type CHECK (type in ('REFUND','RETURN_ITEM','DISCOUNT'))
);

CREATE INDEX IF NOT EXISTS idx_order_adjustments_order ON order_adjustments (order_id);
CREATE INDEX IF NOT EXISTS idx_order_adjustments_store ON order_adjustments (store_id);
CREATE INDEX IF NOT EXISTS idx_order_adjustments_created_at ON order_adjustments (created_at);

CREATE TABLE IF NOT EXISTS order_adjustment_items (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  adjustment_id   uuid NOT NULL REFERENCES order_adjustments(id) ON DELETE CASCADE,
  order_item_id   uuid NOT NULL REFERENCES order_items(id),
  line_no         integer NOT NULL,
  goods_name      varchar(64) NOT NULL,
  quantity        integer NOT NULL CHECK (quantity > 0),
  amount          numeric(10,2) NOT NULL CHECK (amount > 0),
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_adjustment_item UNIQUE (adjustment_id, order_item_id)
);

CREATE INDEX IF NOT EXISTS idx_order_adjustment_items_adjustment ON order_adjustment_items (adjustment_id);
CREATE INDEX IF NOT EXISTS idx_order_adjustment_items_order_item ON order_adjustment_items (order_item_id);
