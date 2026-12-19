-- 0019：桌台档案（web-management 店外配置，desktop 只读消费）。
-- 桌台占用态由桌台会话派生，不落在档案表；本表只存档案与排序。
CREATE TABLE IF NOT EXISTS dining_tables (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id    uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  name        varchar(32) NOT NULL,
  zone        varchar(32),
  capacity    integer NOT NULL CHECK (capacity > 0),
  status      varchar(16) NOT NULL DEFAULT 'ENABLED' CHECK (status IN ('ENABLED','DISABLED')),
  sort_order  integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_dining_tables_name UNIQUE (store_id, name)
);
CREATE INDEX IF NOT EXISTS idx_dining_tables_store ON dining_tables (store_id, sort_order);

COMMENT ON TABLE dining_tables IS '桌台档案：由店外管理端配置，店内收银台只读消费；占用态由桌台会话派生不落库';
