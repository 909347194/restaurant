-- 门店群图片原图状态机：NONE（无原图）| PENDING（已声明将补传，等待中）| READY（原图已就绪）
-- 补传成功后置 READY；客户端据此明确展示「保存原图 / 保存压缩图」与失败重试状态，不再静默降级。
ALTER TABLE store_chat_messages
  ADD COLUMN original_status varchar(16) NOT NULL DEFAULT 'NONE';

UPDATE store_chat_messages
SET original_status = 'READY'
WHERE original_url IS NOT NULL;

ALTER TABLE store_chat_messages
  ADD CONSTRAINT chk_store_chat_messages_original_status
  CHECK (original_status IN ('NONE', 'PENDING', 'READY'));

CREATE INDEX idx_store_chat_messages_original_pending
  ON store_chat_messages (created_at)
  WHERE original_status = 'PENDING';