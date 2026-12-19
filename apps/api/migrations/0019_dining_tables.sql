-- 0019：桌台档案（门店前厅配置：区域 / 桌名 / 座位数 / 启停用）。
-- 归属 store 域：管理端配置，桌面收银台与扫码点餐只读消费。
-- 桌台占用态是派生态（存在进行中的 table_sessions），不落库，避免两处状态不一致。

CREATE TABLE IF NOT EXISTS dining_tables (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id    uuid NOT NULL REFERENCES stores(id),
  name        varchar(32) NOT NULL,
  zone        varchar(32),
  capacity    integer NOT NULL DEFAULT 4,
  status      varchar(16) NOT NULL DEFAULT 'ENABLED',
  sort_order  integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_dining_table_store_name UNIQUE (store_id, name),
  CONSTRAINT chk_dining_table_status CHECK (status IN ('ENABLED', 'DISABLED')),
  CONSTRAINT chk_dining_table_capacity CHECK (capacity BETWEEN 1 AND 99),
  CONSTRAINT chk_dining_table_sort_order CHECK (sort_order >= 0)
);

-- 供 table_sessions 的复合外键 (table_id, store_id) 使用：数据库层保证「会话与桌台同店」
CREATE UNIQUE INDEX IF NOT EXISTS uq_dining_tables_id_store ON dining_tables (id, store_id);
CREATE INDEX IF NOT EXISTS idx_dining_tables_store ON dining_tables (store_id, sort_order);

COMMENT ON COLUMN dining_tables.zone IS '区域/分区（大厅/包间/露台），为空归入未分区';
COMMENT ON COLUMN dining_tables.status IS 'ENABLED 启用可开台 / DISABLED 停用（只影响新开台，不影响进行中会话）';
