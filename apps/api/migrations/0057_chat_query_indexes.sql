-- 0057：聊天/通知分页稳定排序索引补齐 id 列
-- 现有 (store_id, created_at) / (employee_id, created_at DESC) 能过滤时间范围，
-- 但列表查询 ORDER BY created_at DESC, id DESC（同毫秒按 id 稳定排序）仍需额外排序；
-- 补复合索引让分页/投递列表直接走索引顺序，避免消息量大后的排序开销。
CREATE INDEX IF NOT EXISTS idx_store_chat_messages_store_time_id
  ON store_chat_messages (store_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_notifications_employee_time_id
  ON notifications (employee_id, created_at DESC, id DESC);
