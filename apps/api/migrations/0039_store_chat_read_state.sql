-- 门店群已读状态（每人每店一行）：未读数 = 「我的上次已读时间」之后别人发的消息数。
-- 不建消息级已读回执表：门店群是流水式群聊，只关心「上次看到哪」，一行足够；
-- 已有 idx_store_chat_messages_store_created(store_id, created_at) 支撑未读计数，无需新索引。
CREATE TABLE IF NOT EXISTS store_chat_read_states (
  store_id UUID NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  last_read_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (store_id, employee_id)
);