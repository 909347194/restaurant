-- 0016：库存盘点调整 + 采购单号序列（审查修复）。
-- B3：误审核/盘盈亏可通过盘点调整纠正，reason 必填并持久化到流水，审计链完整；
-- B6：采购单号改用数据库序列，避免随机号碰撞与并发重复（对齐 order_no_seq 方案）。

-- 采购单号序列：全局唯一，前缀 PO-日期 由应用层拼装
CREATE SEQUENCE IF NOT EXISTS purchase_order_no_seq START 1;

-- 流水加调整原因（盘点调整必填，采购入库为 NULL）
ALTER TABLE inventory_movements ADD COLUMN IF NOT EXISTS reason varchar(200);

COMMENT ON COLUMN inventory_movements.reason IS '盘点调整/冲销原因；采购入库为 NULL';
