-- 订单取消原因：取消订单时由操作人填写，用于审计留痕（长单/误单/客退等原因归因）。
-- 历史取消单无记录，如实保留 NULL，不回填编造值。
ALTER TABLE orders ADD COLUMN cancel_reason varchar(200);
COMMENT ON COLUMN orders.cancel_reason IS '取消原因（仅 CANCELLED 单有值；操作人填写，2-200 字）';
