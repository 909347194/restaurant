-- 0023：通用操作日志（审计留痕）
-- 只登记关键动作：改价 / 免单 / 取消订单 / 沽清售罄 / 权限配置变更。
-- 设计取舍：不做全接口流水（噪音大、无重点）；只留「会影响钱、库存或对外可见状态」的动作为审计级留痕。
-- before/after 存 JSON 文本，语义由 action 决定（如 PRICE_CHANGE: {price} / ITEM_STATUS_CHANGE: {status}），
-- 展示层按 action 解释，不在表里固化列结构，后续新增动作类型无需改表。

-- store_id 可空：总部级配置（IS_HQ 如角色权限变更）不归属任何门店；门店级动作必填。
CREATE TABLE IF NOT EXISTS operation_logs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id      uuid REFERENCES stores(id),
  action        varchar(24) NOT NULL,
  target_type   varchar(24) NOT NULL,
  -- target_id 用文本：业务对象多为 uuid，但总部级配置（如角色码 STAFF）不是 uuid
  target_id     varchar(64) NOT NULL,
  target_label  varchar(120) NOT NULL DEFAULT '',
  before        jsonb,
  after         jsonb,
  reason        varchar(300),
  operator_id   uuid NOT NULL REFERENCES employees(id),
  operator_name varchar(32) NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_operation_logs_store ON operation_logs (store_id);
CREATE INDEX IF NOT EXISTS idx_operation_logs_action ON operation_logs (action);
CREATE INDEX IF NOT EXISTS idx_operation_logs_target ON operation_logs (target_type, target_id);
CREATE INDEX IF NOT EXISTS idx_operation_logs_created_at ON operation_logs (created_at DESC);
