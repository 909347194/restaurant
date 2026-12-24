-- App 内嵌后厨看板：一次性换票消费记录（jti 主键；兑换成功即落一行，重复兑换失败）
CREATE TABLE IF NOT EXISTS kds_embed_ticket_uses (
  jti varchar(64) PRIMARY KEY,
  store_id uuid NOT NULL,
  user_id uuid NOT NULL,
  consumed_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_kds_embed_ticket_uses_consumed_at
  ON kds_embed_ticket_uses (consumed_at);
