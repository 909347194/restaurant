-- 0020：桌台会话（一桌一用餐一会话）与订单挂接。
-- 状态机：OPEN（用餐中）→ SETTLED（待清台）→ CLOSED（已清台）；超时未落单 → ABANDONED（幽灵会话释放）。
-- 占用态派生：桌台存在 OPEN / SETTLED 会话即占用，不落库。

CREATE TABLE IF NOT EXISTS table_sessions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id       uuid NOT NULL REFERENCES stores(id),
  table_id       uuid NOT NULL REFERENCES dining_tables(id),
  status         varchar(16) NOT NULL DEFAULT 'OPEN',
  party_size     integer NOT NULL,
  opened_by      uuid REFERENCES employees(id),
  opened_by_name varchar(32) NOT NULL,
  source         varchar(16) NOT NULL DEFAULT 'POS',
  opened_at      timestamptz NOT NULL DEFAULT now(),
  settled_at     timestamptz,
  closed_at      timestamptz,
  remark         varchar(200),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  -- 同店约束：会话与桌台必须同店（复合外键，service 校验之外的第二道防线）
  CONSTRAINT fk_table_sessions_table_store FOREIGN KEY (table_id, store_id)
    REFERENCES dining_tables (id, store_id),
  CONSTRAINT chk_table_sessions_status CHECK (status IN ('OPEN', 'SETTLED', 'CLOSED', 'ABANDONED')),
  CONSTRAINT chk_table_sessions_party_size CHECK (party_size BETWEEN 1 AND 99),
  CONSTRAINT chk_table_sessions_source CHECK (source IN ('POS', 'QR'))
);

-- 供 orders 的复合外键 (table_session_id, store_id) 使用：订单与会话必须同店
CREATE UNIQUE INDEX IF NOT EXISTS uq_table_sessions_id_store ON table_sessions (id, store_id);

-- 同桌同时只允许一个占用态会话（OPEN 或 SETTLED）：
-- 比设计稿的「仅 OPEN 唯一」更强——待清台（SETTLED）桌台也不允许直接再开台，必须先清台释放。
CREATE UNIQUE INDEX IF NOT EXISTS uq_table_sessions_active_table
  ON table_sessions (table_id) WHERE status IN ('OPEN', 'SETTLED');

CREATE INDEX IF NOT EXISTS idx_table_sessions_store_status ON table_sessions (store_id, status);
CREATE INDEX IF NOT EXISTS idx_table_sessions_store_opened ON table_sessions (store_id, opened_at);

-- 订单挂接会话：table_no 文本快照继续保留（快照原则），table_session_id 是关联不是替代
ALTER TABLE orders ADD COLUMN IF NOT EXISTS table_session_id uuid;
ALTER TABLE orders DROP CONSTRAINT IF EXISTS fk_orders_table_session;
ALTER TABLE orders ADD CONSTRAINT fk_orders_table_session FOREIGN KEY (table_session_id, store_id)
  REFERENCES table_sessions (id, store_id);
CREATE INDEX IF NOT EXISTS idx_orders_table_session ON orders (table_session_id);

COMMENT ON COLUMN table_sessions.status IS 'OPEN 用餐中 / SETTLED 待清台 / CLOSED 已清台 / ABANDONED 超时未落单自动放弃';
COMMENT ON COLUMN table_sessions.source IS 'POS 收银台开台 / QR 顾客扫桌码开台（预留）';
COMMENT ON COLUMN orders.table_session_id IS '挂接的桌台会话；外带单与历史订单为空，同店由复合外键保证';
