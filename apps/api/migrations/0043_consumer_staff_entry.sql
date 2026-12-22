-- 员工代客点单：换票一次性消费记录（员工令牌 → ticket → H5 兑换游客凭证）。
-- jti 主键即幂等键：兑换时 INSERT ... ON CONFLICT DO NOTHING，插不进去 = 已被兑换过。
-- ticket 本身只有 120 秒有效，过期的行不影响判断，只作留痕（按 consumed_at 清理即可）。
CREATE TABLE IF NOT EXISTS consumer_entry_ticket_uses (
  jti         VARCHAR(64) PRIMARY KEY,
  scope       VARCHAR(16) NOT NULL,
  staff_id    UUID NOT NULL,
  staff_name  VARCHAR(64) NOT NULL,
  store_id    UUID NOT NULL,
  session_id  UUID NOT NULL,
  consumed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_consumer_entry_ticket_uses_consumed_at
  ON consumer_entry_ticket_uses (consumed_at);
