-- 0035：顾客会员与微信登录（小程序 M3）
-- 1) consumer_members：会员主体（跨桌/跨店历史订单归属；本期无积分/折扣/储值）；
-- 2) consumer_member_identities：第三方身份（P0 仅 WECHAT；provider+app_id+open_id 唯一）；
-- 3) orders 增加 member_id / client_platform（订单来源 source 继续由会话令牌 channel 决定）。
-- 设计文档：docs/design/2026-12-20-顾客小程序设计.md §四。

CREATE TABLE IF NOT EXISTS consumer_members (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  status         varchar(16) NOT NULL DEFAULT 'ACTIVE',
  nickname       varchar(64),
  avatar_url     varchar(500),
  phone          varchar(20),
  created_at     timestamptz NOT NULL DEFAULT now(),
  last_login_at  timestamptz,
  CONSTRAINT chk_consumer_members_status CHECK (status IN ('ACTIVE','DISABLED'))
);
COMMENT ON TABLE consumer_members IS '顾客会员主体（仅身份与历史订单归属，不含积分/折扣/储值）';

CREATE TABLE IF NOT EXISTS consumer_member_identities (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id   uuid NOT NULL REFERENCES consumer_members(id) ON DELETE CASCADE,
  provider    varchar(16) NOT NULL,
  app_id      varchar(64) NOT NULL,
  open_id     varchar(128) NOT NULL,
  union_id    varchar(128),
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_consumer_member_identities_provider CHECK (provider IN ('WECHAT','ALIPAY','DOUYIN'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_consumer_member_identities_open
  ON consumer_member_identities (provider, app_id, open_id);
CREATE INDEX IF NOT EXISTS idx_consumer_member_identities_member
  ON consumer_member_identities (member_id);

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS member_id uuid REFERENCES consumer_members(id) ON DELETE SET NULL;
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS client_platform varchar(16);
ALTER TABLE orders ADD CONSTRAINT chk_orders_client_platform
  CHECK (client_platform IS NULL OR client_platform IN ('H5','WECHAT_MINI','ALIPAY_MINI','DOUYIN_MINI'));
CREATE INDEX IF NOT EXISTS idx_orders_member_created
  ON orders (member_id, created_at);

COMMENT ON COLUMN orders.member_id IS '下单会员（顾客登录后由会话令牌 mid 写入；游客单为空）';
COMMENT ON COLUMN orders.client_platform IS '顾客客户端平台（WECHAT_MINI/H5 等；仅登录后顾客单写入）';
