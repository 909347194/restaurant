-- 0018：C 日结锁定（按门店 × 北京自然日）。
-- 边界：开班/结班/交接归 desktop 店内端，本表只承载店外管理端的日结锁定/反结与审计。
-- 核心：某店某北京自然日 LOCKED 后，收款/售后写入在 service 层拒绝；反结记录操作人与原因。

-- 日结单：唯一键 (store_id, biz_date)，一个门店一个北京自然日只有一行。
CREATE TABLE IF NOT EXISTS daily_settlements (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id      uuid NOT NULL REFERENCES stores(id),
  biz_date      date NOT NULL,
  status        varchar(16) NOT NULL DEFAULT 'OPEN',
  locked_at     timestamptz,
  locked_by     uuid REFERENCES employees(id),
  locked_by_name varchar(32),
  unlocked_at   timestamptz,
  unlocked_by   uuid REFERENCES employees(id),
  unlocked_by_name varchar(32),
  unlock_reason varchar(300),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_daily_settlement_store_date UNIQUE (store_id, biz_date),
  CONSTRAINT chk_daily_settlement_status CHECK (status in ('OPEN','LOCKED'))
);
CREATE INDEX IF NOT EXISTS idx_daily_settlements_store ON daily_settlements (store_id);
CREATE INDEX IF NOT EXISTS idx_daily_settlements_biz_date ON daily_settlements (biz_date);
CREATE INDEX IF NOT EXISTS idx_daily_settlements_status ON daily_settlements (status);

-- 锁定/反结审计：每次状态变更留痕，链出操作人、原因、时间。
CREATE TABLE IF NOT EXISTS settlement_events (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  settlement_id uuid NOT NULL REFERENCES daily_settlements(id) ON DELETE CASCADE,
  action        varchar(16) NOT NULL,
  reason        varchar(300),
  actor_id      uuid REFERENCES employees(id),
  actor_name    varchar(32),
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_settlement_event_action CHECK (action in ('LOCK','UNLOCK'))
);
CREATE INDEX IF NOT EXISTS idx_settlement_events_settlement ON settlement_events (settlement_id, created_at);

COMMENT ON COLUMN daily_settlements.biz_date IS '北京自然日（Asia/Shanghai），与资金日报口径一致';
COMMENT ON COLUMN daily_settlements.status IS 'OPEN 可写入 / LOCKED 拒绝收款与售后写入';
COMMENT ON COLUMN settlement_events.action IS 'LOCK 锁定 / UNLOCK 反结';
