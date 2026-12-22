-- 顾客端体验增强：呼叫服务员记录 + 最小埋点事件。
-- 说明：
-- - consumer_service_requests 记录顾客呼叫服务员（同会话 30 秒内去重由服务层控制），
--   当前仅落库并广播给门店员工实时通道，后续桌面/App 可接确认（ACK）流程；
-- - consumer_analytics_events 只做产品漏斗分析，不存 openid/手机号等个人敏感信息，
--   事件属性由客户端传入，令牌上下文由服务端从游客/会员令牌解析。

CREATE TABLE IF NOT EXISTS consumer_service_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id UUID NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  table_session_id UUID NOT NULL REFERENCES table_sessions(id) ON DELETE CASCADE,
  guest_id UUID NOT NULL,
  request_type VARCHAR(24) NOT NULL DEFAULT 'CALL_STAFF',
  note VARCHAR(80),
  status VARCHAR(16) NOT NULL DEFAULT 'PENDING',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  acknowledged_at TIMESTAMPTZ,
  acknowledged_by UUID REFERENCES employees(id) ON DELETE SET NULL,
  CONSTRAINT chk_consumer_service_requests_type CHECK (request_type IN ('CALL_STAFF')),
  CONSTRAINT chk_consumer_service_requests_status CHECK (status IN ('PENDING', 'ACKED', 'CANCELLED'))
);

CREATE INDEX IF NOT EXISTS idx_consumer_service_requests_store_status_created
  ON consumer_service_requests (store_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_consumer_service_requests_session_created
  ON consumer_service_requests (table_session_id, created_at DESC);

CREATE TABLE IF NOT EXISTS consumer_analytics_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_name VARCHAR(64) NOT NULL,
  store_id UUID,
  table_session_id UUID,
  guest_id UUID,
  member_id UUID,
  channel VARCHAR(24),
  platform VARCHAR(24),
  props JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_consumer_analytics_events_created
  ON consumer_analytics_events (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_consumer_analytics_events_store_created
  ON consumer_analytics_events (store_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_consumer_analytics_events_name_created
  ON consumer_analytics_events (event_name, created_at DESC);
