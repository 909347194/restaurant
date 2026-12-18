-- 0010：修正 0009 的约束清理遗漏。
-- 0007 中状态 CHECK 是列内内联写法，PostgreSQL 自动命名为 orders_status_check；
-- 0009 误 DROP 了并不存在的 chk_orders_status，导致旧约束（不含 PREPARING）与新约束并存。
-- 迁移不可变，故用增量迁移删掉旧约束，保留 0009 新建的 chk_orders_status。

ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
