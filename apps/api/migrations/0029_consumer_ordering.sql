-- 0029：顾客扫码点单（web-consumer P0）
-- 1) 门店级顾客点单配置（默认关闭，逐店开启；暂停接单为独立开关）；
-- 2) 同桌共享购物车（服务端唯一事实源：session_carts / items / 命令幂等 ops）；
-- 3) 订单来源与匿名顾客下单：orders.created_by 允许为空（顾客自助无员工身份），
--    新增 source / guest_id / client_request_id（提交幂等键）。
-- 设计文档：docs/design/2026-12-20-顾客扫码点单web-consumer设计.md

CREATE TABLE store_consumer_settings (
  store_id           uuid PRIMARY KEY REFERENCES stores(id) ON DELETE CASCADE,
  ordering_enabled   boolean NOT NULL DEFAULT false,
  accepting_orders   boolean NOT NULL DEFAULT true,
  allow_self_open    boolean NOT NULL DEFAULT true,
  announcement       varchar(200),
  updated_by         uuid REFERENCES employees(id) ON DELETE SET NULL,
  updated_at         timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE store_consumer_settings IS '门店级顾客扫码点单配置（未配置的门店按默认值：总开关关闭）';

CREATE TABLE session_carts (
  session_id  uuid PRIMARY KEY REFERENCES table_sessions(id) ON DELETE CASCADE,
  store_id    uuid NOT NULL REFERENCES stores(id),
  version     integer NOT NULL DEFAULT 0,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE session_cart_items (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id        uuid NOT NULL REFERENCES session_carts(session_id) ON DELETE CASCADE,
  store_goods_id    uuid NOT NULL,
  sku_id            uuid,
  option_ids        jsonb NOT NULL DEFAULT '[]'::jsonb,
  quantity          integer NOT NULL CHECK (quantity >= 1 AND quantity <= 999),
  remark            varchar(100),
  created_by_guest  uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_session_cart_items_session ON session_cart_items(session_id);

CREATE TABLE session_cart_ops (
  op_id       varchar(64) PRIMARY KEY,
  session_id  uuid NOT NULL REFERENCES table_sessions(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_session_cart_ops_session ON session_cart_ops(session_id);

ALTER TABLE orders ALTER COLUMN created_by DROP NOT NULL;
ALTER TABLE orders ADD COLUMN source varchar(16) NOT NULL DEFAULT 'STAFF';
ALTER TABLE orders ADD COLUMN guest_id uuid;
ALTER TABLE orders ADD COLUMN client_request_id varchar(64);
ALTER TABLE orders ADD CONSTRAINT chk_orders_source
  CHECK (source IN ('STAFF','CUSTOMER_QR','CUSTOMER_MINI'));
CREATE UNIQUE INDEX uq_orders_client_request
  ON orders(store_id, client_request_id) WHERE client_request_id IS NOT NULL;
COMMENT ON COLUMN orders.source IS '订单来源：STAFF=员工点单；CUSTOMER_QR=顾客扫码H5；CUSTOMER_MINI=顾客小程序';
COMMENT ON COLUMN orders.client_request_id IS '顾客提交幂等键（同一门店内唯一），员工单为空';