-- 门店全员群消息（对讲机式即时沟通）：群按门店天然派生，不建群表/成员表。
-- 发送人姓名与角色为发送时快照；同门店同发送人同 client_msg_id 唯一，弱网重试幂等。
CREATE TABLE IF NOT EXISTS store_chat_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id UUID NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  sender_id UUID NOT NULL REFERENCES employees(id),
  sender_name VARCHAR(32) NOT NULL,
  sender_roles TEXT[] NOT NULL,
  content VARCHAR(500) NOT NULL,
  client_msg_id VARCHAR(64) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_store_chat_messages_store_created
  ON store_chat_messages (store_id, created_at);

CREATE UNIQUE INDEX IF NOT EXISTS uq_store_chat_messages_client
  ON store_chat_messages (store_id, sender_id, client_msg_id);
