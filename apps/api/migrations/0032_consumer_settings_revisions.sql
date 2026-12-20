-- 门店顾客点单配置发布记录：每次保存/门店快捷开关/回滚都生成一条全量快照，支持总部按版本回滚。
CREATE TABLE IF NOT EXISTS store_consumer_settings_revisions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id UUID NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  snapshot JSONB NOT NULL,
  source VARCHAR(16) NOT NULL DEFAULT 'HQ',
  operator_id UUID REFERENCES employees(id) ON DELETE SET NULL,
  operator_name VARCHAR(64),
  note VARCHAR(200),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_store_consumer_revisions_store_version UNIQUE (store_id, version),
  CONSTRAINT chk_store_consumer_revisions_source CHECK (source IN ('HQ', 'STORE', 'ROLLBACK'))
);

CREATE INDEX IF NOT EXISTS idx_store_consumer_revisions_store_created
  ON store_consumer_settings_revisions (store_id, created_at DESC);
