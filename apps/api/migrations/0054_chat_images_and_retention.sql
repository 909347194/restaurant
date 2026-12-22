-- 门店群：支持图片消息（图片文件存放在本地上传目录，数据库只存相对 URL 与尺寸）；
-- 语音对讲只走 Socket 实时广播，不落库，因此不增加任何语音字段/表。
ALTER TABLE store_chat_messages
  ADD COLUMN kind varchar(16) NOT NULL DEFAULT 'TEXT',
  ADD COLUMN image_url varchar(500),
  ADD COLUMN image_width integer,
  ADD COLUMN image_height integer;

ALTER TABLE store_chat_messages
  ADD CONSTRAINT chk_store_chat_messages_kind CHECK (kind IN ('TEXT', 'IMAGE'));

-- 定时清理按 created_at 全表删除过期消息，已有索引以 store_id 为前导列无法覆盖此查询
CREATE INDEX idx_store_chat_messages_created_at ON store_chat_messages (created_at);