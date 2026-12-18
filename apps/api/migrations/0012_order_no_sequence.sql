-- 订单号序号不再取「当日订单数」：并发下单两个事务会读到相同计数，撞 orders_order_no 唯一约束；
-- 调整历史订单 created_at 也会让计数错位。改用数据库序列提供全局唯一序号，前缀仍保留日期便于人工识别。
CREATE SEQUENCE IF NOT EXISTS order_no_seq START 1;
