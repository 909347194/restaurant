-- 0006：修正 0005 遗留的分类索引落点
-- 背景：0005 第 23 行把旧索引 idx_dishes_category（建在旧 category 字符串列上）
--   RENAME 成 idx_goods_category，导致第 73 行
--   CREATE INDEX IF NOT EXISTS idx_goods_category ON goods (category_id)
--   因同名被跳过，新外键 category_id 实际没有索引。
-- 修法：旧索引正名保留（category 过渡列仍可能被读），在新外键 category_id 上补建索引。
-- 本迁移幂等，可在测试库（已执行 0005）与主库（即将执行 0005）上分别执行。

ALTER INDEX IF EXISTS idx_goods_category RENAME TO idx_goods_category_legacy;
CREATE INDEX IF NOT EXISTS idx_goods_category_id ON goods (category_id);

COMMENT ON INDEX idx_goods_category_id IS 'goods.category_id 外键索引：分类筛选与外键删除检查走此索引';
