-- Agent 会话与消息：顾客对话落库，anonymous-first（guestId 归属，预留账号绑定）
-- 内部人员（管理员/财务/员工）对话不落库，故 actor_type 虽预留 EMPLOYEE，一期只有 CUSTOMER 写入。

CREATE TABLE IF NOT EXISTS agent_conversations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_type      varchar(16) NOT NULL,
  guest_id        varchar(64),
  store_id        uuid NOT NULL REFERENCES stores(id),
  agent_role      varchar(32) NOT NULL,
  title           varchar(100),
  status          varchar(16) NOT NULL DEFAULT 'ACTIVE',
  -- 未来顾客账号体系接入时回填，历史会话零迁移归到账号；一期恒空
  account_id      varchar(64),
  account_type    varchar(16),
  message_count   integer NOT NULL DEFAULT 0,
  last_message_at timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_agent_conv_actor CHECK (actor_type in ('CUSTOMER','EMPLOYEE')),
  CONSTRAINT chk_agent_conv_status CHECK (status in ('ACTIVE','ARCHIVED')),
  -- CUSTOMER 必须有 guestId；EMPLOYEE 不落库但保留约束完整性（账号绑定后 guestId 可空由 account_id 归属）
  CONSTRAINT chk_agent_conv_identity CHECK (
    (actor_type = 'CUSTOMER' AND (guest_id IS NOT NULL OR account_id IS NOT NULL))
    OR actor_type = 'EMPLOYEE'
  )
);

CREATE INDEX IF NOT EXISTS idx_agent_conv_guest_updated ON agent_conversations(guest_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_conv_store_updated ON agent_conversations(store_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_conv_account ON agent_conversations(account_id) WHERE account_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS agent_messages (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES agent_conversations(id) ON DELETE CASCADE,
  seq             integer NOT NULL,
  role            varchar(16) NOT NULL,
  content         jsonb NOT NULL,
  tool_name       varchar(64),
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_agent_msg_role CHECK (role in ('user','assistant','toolResult')),
  CONSTRAINT uq_agent_msg_seq UNIQUE (conversation_id, seq)
);

-- 说明：不在 (conversation_id, seq) 上建普通索引——uq_agent_msg_seq 唯一约束已自带该索引，
-- 重复建普通索引只会增加写放大。该索引的历史残留由 0034 增量迁移清理。
